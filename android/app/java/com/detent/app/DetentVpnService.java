package com.detent.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.IpPrefix;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.VpnService;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Log;

import org.json.JSONObject;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.Collections;
import java.util.List;

import io.nekohasekai.libbox.CommandServer;
import io.nekohasekai.libbox.CommandServerHandler;
import io.nekohasekai.libbox.ConnectionOwner;
import io.nekohasekai.libbox.InterfaceUpdateListener;
import io.nekohasekai.libbox.Libbox;
import io.nekohasekai.libbox.OverrideOptions;
import io.nekohasekai.libbox.RoutePrefix;
import io.nekohasekai.libbox.RoutePrefixIterator;
import io.nekohasekai.libbox.StringBox;
import io.nekohasekai.libbox.StringIterator;
import io.nekohasekai.libbox.SystemProxyStatus;
import io.nekohasekai.libbox.TunOptions;

/**
 * Android VpnService running the real sing-box (libbox) in-process.
 * Flow: JS builds the sing-box config -> ACTION_START -> libbox CommandServer -> libbox asks us for a
 * tun fd (openTun) -> VpnService.Builder.establish(). libbox calls autoDetectInterfaceControl(fd) for
 * its own sockets so they are protected from the tunnel (VpnService.protect).
 */
public class DetentVpnService extends VpnService implements CommandServerHandler, PlatformDefaults {
    static final String TAG = "DetentVpn";
    static final String ACTION_START = "com.detent.app.action.VPN_START";
    static final String ACTION_STOP = "com.detent.app.action.VPN_STOP";
    static final String ACTION_IDLE = "com.detent.app.action.VPN_IDLE";
    static final String EXTRA_CONFIG = "config";
    static final String EXTRA_CLASH_PORT = "clash_port";
    static final String EXTRA_KILL_SWITCH = "kill_switch";
    private static final String CHANNEL_ID = "detent_vpn";
    private static final int NOTIF_ID = 101;

    private static volatile DetentVpnService instance;
    static volatile String state = "disconnected";
    static volatile long since = 0;
    static volatile String lastError = null;
    private static volatile String idleServerName = "";

    private volatile CommandServer server;
    private volatile ParcelFileDescriptor tunPfd;
    private volatile boolean stopping = false;
    private volatile boolean killSwitch = false;
    private volatile boolean foreground = false;
    private volatile String serverName = "";

    /** Tracks the underlying default network and reports it to libbox (see AndroidNet). */
    private final AndroidNet.Monitor netMonitor = new AndroidNet.Monitor();

    // ---------------------------------------------------------------- static state helpers

    static JSONObject statusJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("state", state);
            o.put("since", since > 0 ? since : JSONObject.NULL);
            o.put("error", lastError != null ? lastError : JSONObject.NULL);
        } catch (Throwable ignored) {
            /* never throws for these values */
        }
        return o;
    }

    static boolean isRunning() {
        return "connected".equals(state) || "connecting".equals(state);
    }

    static void emitState(String newState, String error) {
        state = newState;
        lastError = error;
        if ("disconnected".equals(newState) || "failed".equals(newState)) since = 0;
        DetentVpnService s = instance;
        if (s != null) {
            s.refreshNotification();
            DetentTileService.requestUpdate(s);
        }
        Events.emit("vpn", statusJson());
    }

    /** Start (or wake) the idle foreground notification without touching an active tunnel. */
    static void startIdle(Context ctx) {
        try {
            Intent i = new Intent(ctx, DetentVpnService.class);
            i.setAction(ACTION_IDLE);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable ignored) {
            /* service start not allowed in this state */
        }
    }

    /** Update the server name shown in the persistent notification. */
    static void updateServerName(String name) {
        String clean = name == null ? "" : name.trim();
        idleServerName = clean;
        DetentVpnService s = instance;
        if (s != null) {
            s.serverName = clean;
            s.refreshNotification();
            DetentTileService.requestUpdate(s);
        }
    }

    static void refreshNotificationStatic() {
        DetentVpnService s = instance;
        if (s != null) s.refreshNotification();
    }

    /** Called by the activity when VpnService.prepare() was declined. */
    static void permissionDenied() {
        emitState("disconnected", "permission_denied");
    }

    /** Protect a socket fd from being routed into our own tun (used by the probe runner too). */
    static boolean protectFd(int fd) {
        DetentVpnService s = instance;
        if (s == null) return false;
        try {
            return s.protect(fd);
        } catch (Throwable e) {
            return false;
        }
    }

    /** Protect a Java socket (used by the native TCP ping so it measures the direct path). */
    static boolean protectSocket(java.net.Socket socket) {
        DetentVpnService s = instance;
        if (s == null || socket == null) return false;
        try {
            return s.protect(socket);
        } catch (Throwable e) {
            return false;
        }
    }

    // ---------------------------------------------------------------- lifecycle

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        serverName = idleServerName;
        AndroidNet.init(this);
        createChannel();
    }

    @Override
    public void onDestroy() {
        if (instance == this) instance = null;
        foreground = false;
        stopping = true;
        netMonitor.close();
        closeServerQuietly();
        closeTun();
        if ("connected".equals(state) || "connecting".equals(state)) emitState("disconnected", null);
        super.onDestroy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_IDLE.equals(action)) {
            if (idleServerName != null && !idleServerName.isEmpty()) serverName = idleServerName;
            if (!"connected".equals(state) && !"connecting".equals(state) && !"disconnecting".equals(state) && !"failed".equals(state)) {
                state = "disconnected";
            }
            ensureForeground();
            return START_NOT_STICKY;
        }
        if (ACTION_START.equals(action)) {
            final String config = intent.getStringExtra(EXTRA_CONFIG);
            if (config == null) {
                ensureForeground();
                return START_NOT_STICKY;
            }
            killSwitch = intent.getBooleanExtra(EXTRA_KILL_SWITCH, false);
            stopping = false;
            state = "connecting";
            lastError = null;
            since = 0;
            ensureForeground();
            Events.emit("vpn", statusJson());
            Thread t = new Thread(() -> runStart(config), "detent-vpn-start");
            t.start();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(action)) {
            stopping = true;
            if (server != null) state = "disconnecting";
            ensureForeground();
            Thread t = new Thread(this::runStop, "detent-vpn-stop");
            t.start();
            return START_NOT_STICKY;
        }
        ensureForeground();
        return START_NOT_STICKY;
    }

    /** Keep a foreground notification alive in every state so Start/Stop stay reachable. */
    private void ensureForeground() {
        try {
            if (!foreground) {
                startForegroundCompat(buildNotification());
                foreground = true;
                DetentTileService.requestUpdate(this);
            } else {
                refreshNotification();
            }
        } catch (Throwable ignored) {
            /* notification failed; tunnel logic still runs */
        }
    }

    private void runStart(String config) {
        try {
            LibboxInit.ensure(this);
            CommandServer cs = server;
            if (cs == null) {
                cs = Libbox.newCommandServer(this, this);
                if (cs == null) throw new IllegalStateException("newCommandServer returned null");
                cs.start();
                server = cs;
            }
            if (stopping) return;
            OverrideOptions o = new OverrideOptions();
            o.setAutoRedirect(false);
            cs.startOrReloadService(config, o);
            if (stopping) return;
            since = System.currentTimeMillis();
            emitState("connected", null);
        } catch (Throwable e) {
            Log.e(TAG, "start failed", e);
            String msg = e.getMessage() != null ? e.getMessage() : e.toString();
            closeServerQuietly();
            closeTun();
            emitState("failed", msg);
            ensureForeground();
        }
    }

    private void runStop() {
        closeServerQuietly();
        closeTun();
        emitState("disconnected", null);
        ensureForeground();
    }

    private void closeServerQuietly() {
        CommandServer cs = server;
        server = null;
        if (cs != null) {
            try {
                cs.closeService();
            } catch (Throwable ignored) {
                /* already closed */
            }
            try {
                cs.close();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }

    private void closeTun() {
        ParcelFileDescriptor p = tunPfd;
        tunPfd = null;
        if (p != null) {
            try {
                p.close();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }

    // ---------------------------------------------------------------- notification

    private void createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Detent VPN", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            ch.setSound(null, null);
            ch.enableVibration(false);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private boolean tunnelActive() {
        return "connected".equals(state) || "connecting".equals(state) || "disconnecting".equals(state);
    }

    private String stateLabel() {
        if ("connecting".equals(state)) return "Подключение…";
        if ("connected".equals(state)) return "Подключено";
        if ("disconnecting".equals(state)) return "Отключение…";
        if ("failed".equals(state)) return "Ошибка подключения";
        return "Отключено";
    }

    private android.app.Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String name = serverName == null ? "" : serverName.trim();
        android.app.Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new android.app.Notification.Builder(this, CHANNEL_ID)
                : new android.app.Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_detent)
                .setContentTitle(name.isEmpty() ? "Detent" : name)
                .setContentText(stateLabel())
                .setSubText("Detent")
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setCategory(android.app.Notification.CATEGORY_SERVICE);
        if (Build.VERSION.SDK_INT >= 21) b.setVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        if (tunnelActive()) {
            Intent stop = new Intent(this, DetentVpnService.class);
            stop.setAction(ACTION_STOP);
            PendingIntent stopPi = PendingIntent.getService(this, 3, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Action stopAction = new Notification.Action.Builder(
                    android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_pause),
                    "Отключить",
                    stopPi).build();
            b.addAction(stopAction);
        } else {
            Intent start = new Intent(this, MainActivity.class);
            start.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            start.putExtra(MainActivity.EXTRA_TILE_TOGGLE, true);
            PendingIntent startPi = PendingIntent.getActivity(this, 4, start, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Action startAction = new Notification.Action.Builder(
                    android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_play),
                    "Подключить",
                    startPi).build();
            b.addAction(startAction);
        }
        return b.build();
    }

    private void refreshNotification() {
        try {
            if (!foreground) return;
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIF_ID, buildNotification());
        } catch (Throwable ignored) {
            /* ignore */
        }
    }

    private void startForegroundCompat(android.app.Notification n) {
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    // ---------------------------------------------------------------- VpnService.Builder (openTun)

    @Override
    public int openTun(TunOptions options) throws Exception {
        if (prepare(this) != null) throw new IllegalStateException("android: missing vpn permission");
        Builder b = new Builder().setSession("Detent").setMtu(options.getMTU());
        if (Build.VERSION.SDK_INT >= 29) b.setMetered(false);
        // Kill switch: block connections that try to bypass the VPN while the tunnel is running.
        if (killSwitch) b.setBlocking(true);

        boolean hasV4 = false;
        boolean hasV6 = false;
        RoutePrefixIterator it4 = options.getInet4Address();
        while (it4 != null && it4.hasNext()) {
            RoutePrefix p = it4.next();
            b.addAddress(p.address(), p.prefix());
            hasV4 = true;
        }
        RoutePrefixIterator it6 = options.getInet6Address();
        while (it6 != null && it6.hasNext()) {
            RoutePrefix p = it6.next();
            b.addAddress(p.address(), p.prefix());
            hasV6 = true;
        }

        if (options.getAutoRoute()) {
            StringBox dnsMode = options.getDNSMode();
            if (dnsMode != null && !Libbox.DNSModeDisabled.equals(dnsMode.getValue())) {
                try {
                    StringIterator dns = options.getDNSServerAddress();
                    while (dns != null && dns.hasNext()) {
                        String s = dns.next();
                        if (s != null && !s.isEmpty()) b.addDnsServer(s);
                    }
                } catch (Throwable e) {
                    Log.w(TAG, "dns servers", e);
                }
            }
            if (Build.VERSION.SDK_INT >= 33) {
                RoutePrefixIterator ra4 = options.getInet4RouteAddress();
                boolean any4 = false;
                while (ra4 != null && ra4.hasNext()) {
                    RoutePrefix p = ra4.next();
                    b.addRoute(new IpPrefix(InetAddress.getByName(p.address()), p.prefix()));
                    any4 = true;
                }
                if (!any4 && hasV4) b.addRoute("0.0.0.0", 0);
                RoutePrefixIterator ra6 = options.getInet6RouteAddress();
                boolean any6 = false;
                while (ra6 != null && ra6.hasNext()) {
                    RoutePrefix p = ra6.next();
                    b.addRoute(new IpPrefix(InetAddress.getByName(p.address()), p.prefix()));
                    any6 = true;
                }
                if (!any6 && hasV6) b.addRoute("::", 0);
                RoutePrefixIterator ex4 = options.getInet4RouteExcludeAddress();
                while (ex4 != null && ex4.hasNext()) {
                    RoutePrefix p = ex4.next();
                    b.excludeRoute(new IpPrefix(InetAddress.getByName(p.address()), p.prefix()));
                }
                RoutePrefixIterator ex6 = options.getInet6RouteExcludeAddress();
                while (ex6 != null && ex6.hasNext()) {
                    RoutePrefix p = ex6.next();
                    b.excludeRoute(new IpPrefix(InetAddress.getByName(p.address()), p.prefix()));
                }
            } else {
                RoutePrefixIterator rr4 = options.getInet4RouteRange();
                while (rr4 != null && rr4.hasNext()) {
                    RoutePrefix p = rr4.next();
                    b.addRoute(p.address(), p.prefix());
                }
                RoutePrefixIterator rr6 = options.getInet6RouteRange();
                while (rr6 != null && rr6.hasNext()) {
                    RoutePrefix p = rr6.next();
                    b.addRoute(p.address(), p.prefix());
                }
            }
            StringIterator inc = options.getIncludePackage();
            while (inc != null && inc.hasNext()) {
                try {
                    b.addAllowedApplication(inc.next());
                } catch (PackageManager.NameNotFoundException e) {
                    Log.w(TAG, "include package not found", e);
                }
            }
            StringIterator exc = options.getExcludePackage();
            while (exc != null && exc.hasNext()) {
                try {
                    b.addDisallowedApplication(exc.next());
                } catch (PackageManager.NameNotFoundException e) {
                    Log.w(TAG, "exclude package not found", e);
                }
            }
        }

        ParcelFileDescriptor pfd = b.establish();
        if (pfd == null) throw new IllegalStateException("android: the application is not prepared or is revoked");
        ParcelFileDescriptor old = tunPfd;
        tunPfd = pfd;
        if (old != null) {
            try {
                old.close();
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
        return pfd.getFd();
    }

    @Override
    public void autoDetectInterfaceControl(int fd) throws Exception {
        try {
            protect(fd);
        } catch (Throwable e) {
            Log.w(TAG, "protect failed", e);
        }
    }

    // ---------------------------------------------------------------- platform: connection owner + default interface monitor

    @Override
    public ConnectionOwner findConnectionOwner(int ipProtocol, String sourceAddress, int sourcePort, String destinationAddress, int destinationPort) throws Exception {
        int uid;
        if (Build.VERSION.SDK_INT >= 29) {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) throw new IllegalStateException("no ConnectivityManager");
            uid = cm.getConnectionOwnerUid(ipProtocol, new InetSocketAddress(sourceAddress, sourcePort), new InetSocketAddress(destinationAddress, destinationPort));
            if (uid == android.os.Process.INVALID_UID) throw new IllegalStateException("connection owner not found");
        } else {
            throw new IllegalStateException("connection owner lookup requires Android 10+");
        }
        String[] pkgs = getPackageManager().getPackagesForUid(uid);
        ConnectionOwner owner = new ConnectionOwner();
        owner.setUserId(uid);
        owner.setUserName(pkgs != null && pkgs.length > 0 ? pkgs[0] : "");
        owner.setProcessPath("");
        List<String> list = pkgs != null ? java.util.Arrays.asList(pkgs) : Collections.<String>emptyList();
        owner.setAndroidPackageNames(new StringListIterator(list));
        return owner;
    }

    @Override
    public void startDefaultInterfaceMonitor(final InterfaceUpdateListener listener) throws Exception {
        netMonitor.start(listener);
    }

    @Override
    public void closeDefaultInterfaceMonitor(InterfaceUpdateListener listener) throws Exception {
        netMonitor.close();
    }

    // ---------------------------------------------------------------- CommandServerHandler

    @Override
    public void serviceStop() throws Exception {
        stopping = true;
        new Thread(this::runStop, "detent-vpn-stop2").start();
    }

    @Override
    public void serviceReload() throws Exception {
        /* config reloads are driven from the app (ACTION_START with a new config) */
    }

    @Override
    public SystemProxyStatus getSystemProxyStatus() throws Exception {
        SystemProxyStatus s = new SystemProxyStatus();
        s.setAvailable(false);
        s.setEnabled(false);
        return s;
    }

    @Override
    public void setSystemProxyEnabled(boolean enabled) throws Exception {
        /* system proxy is a desktop concept; Android uses the tun */
    }

    @Override
    public void triggerNativeCrash() throws Exception {
        throw new UnsupportedOperationException("not supported");
    }

    @Override
    public void writeDebugMessage(String message) {
        Log.d(TAG, String.valueOf(message));
    }

    @Override
    public int connectSSHAgent() throws Exception {
        return -1;
    }
}
