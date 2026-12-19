package com.detent.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.system.OsConstants;
import android.util.Log;

import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import io.nekohasekai.libbox.InterfaceUpdateListener;
import io.nekohasekai.libbox.Libbox;
import io.nekohasekai.libbox.NetworkInterfaceIterator;

/**
 * Shared Android networking helpers for the libbox PlatformInterface (used by both the VPN service
 * and the probe runner).
 *
 * libbox needs two things from us before its router starts:
 *   - the list of usable network interfaces (GetInterfaces);
 *   - the default interface reported synchronously while StartDefaultInterfaceMonitor runs —
 *     otherwise the first DNS lookup / rule-set download fails with "no available network interface".
 *
 * While our VPN is up, the default network of this process is the VPN itself, so the monitor asks
 * ConnectivityManager for the underlying network explicitly (requestNetwork on API 28-30,
 * registerBestMatchingNetworkCallback on API 31+), the same way the upstream Android client does.
 */
final class AndroidNet {
    private static final String TAG = "DetentNet";
    private static final int REGISTER_WAIT_MS = 3000;

    private static volatile Context appContext;
    private static volatile Network underlyingNetwork;

    private AndroidNet() {}

    static void init(Context ctx) {
        if (ctx != null && appContext == null) {
            appContext = ctx.getApplicationContext();
        }
    }

    static ConnectivityManager connectivity() {
        Context ctx = appContext;
        if (ctx == null) return null;
        try {
            return (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        } catch (Throwable e) {
            return null;
        }
    }

    private static boolean isVpn(ConnectivityManager cm, Network network) {
        try {
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
        } catch (Throwable e) {
            return false;
        }
    }

    /** Network to resolve hostnames on: the underlying (non-VPN) default network. */
    static Network dnsNetwork() {
        Network tracked = underlyingNetwork;
        if (tracked != null) return tracked;
        ConnectivityManager cm = connectivity();
        if (cm == null) return null;
        try {
            Network active = cm.getActiveNetwork();
            if (active != null && !isVpn(cm, active)) return active;
        } catch (Throwable ignored) {
            /* fall through */
        }
        try {
            Network[] all = cm.getAllNetworks();
            if (all != null) {
                for (Network n : all) {
                    if (n == null || isVpn(cm, n)) continue;
                    NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                    if (caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) return n;
                }
            }
        } catch (Throwable ignored) {
            /* ignore */
        }
        return null;
    }

    private static void rememberUnderlying(Network network) {
        if (network != null) underlyingNetwork = network;
    }

    // ------------------------------------------------------------------ interfaces (GetInterfaces)

    static NetworkInterfaceIterator getInterfaces() {
        final List<io.nekohasekai.libbox.NetworkInterface> out = new ArrayList<>();
        try {
            ConnectivityManager cm = connectivity();
            if (cm == null) return new NetworkInterfaceListIterator(out);
            Network[] networks = cm.getAllNetworks();
            if (networks == null) return new NetworkInterfaceListIterator(out);
            List<java.net.NetworkInterface> nifs = Collections.list(java.net.NetworkInterface.getNetworkInterfaces());
            for (Network network : networks) {
                if (network == null) continue;
                try {
                    LinkProperties lp = cm.getLinkProperties(network);
                    NetworkCapabilities caps = cm.getNetworkCapabilities(network);
                    if (lp == null || caps == null) continue;
                    String name = lp.getInterfaceName();
                    if (name == null || name.isEmpty()) continue;
                    java.net.NetworkInterface nif = null;
                    for (java.net.NetworkInterface n : nifs) {
                        if (name.equals(n.getName())) {
                            nif = n;
                            break;
                        }
                    }
                    if (nif == null) continue;
                    io.nekohasekai.libbox.NetworkInterface ni = new io.nekohasekai.libbox.NetworkInterface();
                    ni.setIndex(nif.getIndex());
                    ni.setName(name);
                    int mtu = 0;
                    try {
                        mtu = nif.getMTU();
                    } catch (Throwable ignored) {
                        /* some interfaces refuse */
                    }
                    ni.setMTU(mtu);
                    List<String> addrs = new ArrayList<>();
                    try {
                        for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                            if (ia == null || ia.getAddress() == null) continue;
                            String a = ia.getAddress().getHostAddress();
                            if (a == null) continue;
                            int pct = a.indexOf('%');
                            if (pct >= 0) a = a.substring(0, pct);
                            addrs.add(a + "/" + ia.getNetworkPrefixLength());
                        }
                    } catch (Throwable ignored) {
                        /* ignore */
                    }
                    ni.setAddresses(new StringListIterator(addrs));
                    int flags = 0;
                    if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                        flags |= OsConstants.IFF_UP | OsConstants.IFF_RUNNING;
                    }
                    try {
                        if (nif.isLoopback()) flags |= OsConstants.IFF_LOOPBACK;
                        if (nif.isPointToPoint()) flags |= OsConstants.IFF_POINTOPOINT;
                        if (nif.supportsMulticast()) flags |= OsConstants.IFF_MULTICAST;
                    } catch (Throwable ignored) {
                        /* ignore */
                    }
                    ni.setFlags(flags);
                    int type;
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) type = Libbox.InterfaceTypeWIFI;
                    else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) type = Libbox.InterfaceTypeCellular;
                    else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) type = Libbox.InterfaceTypeEthernet;
                    else type = Libbox.InterfaceTypeOther;
                    ni.setType(type);
                    List<String> dns = new ArrayList<>();
                    for (InetAddress a : lp.getDnsServers()) {
                        if (a == null) continue;
                        String h = a.getHostAddress();
                        if (h == null || h.isEmpty()) continue;
                        int pct = h.indexOf('%');
                        if (pct >= 0) h = h.substring(0, pct);
                        dns.add(h);
                    }
                    ni.setDNSServer(new StringListIterator(dns));
                    List<String> gw = new ArrayList<>();
                    try {
                        for (android.net.RouteInfo r : lp.getRoutes()) {
                            if (r.getDestination() != null && r.getDestination().getPrefixLength() == 0 && r.getGateway() != null
                                    && !r.getGateway().isAnyLocalAddress() && r.getGateway().getHostAddress() != null) {
                                gw.add(r.getGateway().getHostAddress());
                            }
                        }
                    } catch (Throwable ignored) {
                        /* ignore */
                    }
                    ni.setGateway(new StringListIterator(gw));
                    ni.setMetered(!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED));
                    out.add(ni);
                } catch (Throwable e) {
                    Log.w(TAG, "interface " + network, e);
                }
            }
        } catch (Throwable e) {
            Log.w(TAG, "getInterfaces", e);
        }
        return new NetworkInterfaceListIterator(out);
    }

    // ------------------------------------------------------------------ monitor helpers

    /** Best-effort synchronous report for PlatformInterface implementations without a Monitor. */
    static void reportDefaultOnce(InterfaceUpdateListener listener) {
        try {
            ConnectivityManager cm = connectivity();
            if (cm == null) return;
            Network network = dnsNetwork();
            if (network == null) return;
            rememberUnderlying(network);
            report(cm, network, listener);
        } catch (Throwable e) {
            Log.w(TAG, "reportDefaultOnce", e);
        }
    }

    private static void report(ConnectivityManager cm, Network network, InterfaceUpdateListener listener) {
        try {
            LinkProperties lp = cm.getLinkProperties(network);
            if (lp == null) return;
            String name = lp.getInterfaceName();
            if (name == null || name.isEmpty()) return;
            int index = -1;
            for (int attempt = 0; attempt < 10 && index < 0; attempt++) {
                try {
                    java.net.NetworkInterface nif = java.net.NetworkInterface.getByName(name);
                    if (nif != null) index = nif.getIndex();
                } catch (Throwable ignored) {
                    /* retry */
                }
                if (index < 0) {
                    try {
                        Thread.sleep(100);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
            }
            if (index < 0) {
                Log.w(TAG, "default interface not found: " + name);
                return;
            }
            rememberUnderlying(network);
            NetworkCapabilities caps = cm.getNetworkCapabilities(network);
            boolean expensive = caps != null && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
            listener.updateDefaultInterface(name, index, expensive, false);
        } catch (Throwable e) {
            Log.w(TAG, "report default interface", e);
        }
    }

    /**
     * Tracks the underlying default network and reports its interface to libbox. One instance per
     * libbox CommandServer (the VPN service and the probe runner each own one).
     */
    static final class Monitor {
        private final Object reportLock = new Object();
        private volatile HandlerThread thread;
        private volatile ConnectivityManager.NetworkCallback callback;
        private volatile Network currentNetwork;

        void start(final InterfaceUpdateListener listener) {
            stop();
            final ConnectivityManager cm = connectivity();
            if (cm == null) throw new IllegalStateException("no ConnectivityManager");
            final CountDownLatch firstReport = new CountDownLatch(1);
            final AtomicBoolean firstDone = new AtomicBoolean(false);
            HandlerThread ht = new HandlerThread("detent-net");
            ht.start();
            thread = ht;
            Handler handler = new Handler(ht.getLooper());
            ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
                private void update(Network network) {
                    if (network == null) return;
                    currentNetwork = network;
                    rememberUnderlying(network);
                    synchronized (reportLock) {
                        report(cm, network, listener);
                    }
                    if (firstDone.compareAndSet(false, true)) firstReport.countDown();
                }

                @Override
                public void onAvailable(Network network) {
                    update(network);
                }

                @Override
                public void onLinkPropertiesChanged(Network network, LinkProperties lp) {
                    Network cur = currentNetwork;
                    if (cur == null || network.equals(cur)) update(network);
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    Network cur = currentNetwork;
                    if (cur == null || network.equals(cur)) update(network);
                }

                @Override
                public void onLost(Network network) {
                    if (network == null || !network.equals(currentNetwork)) return;
                    currentNetwork = null;
                    if (network.equals(underlyingNetwork)) underlyingNetwork = null;
                    synchronized (reportLock) {
                        try {
                            listener.updateDefaultInterface("", -1, false, false);
                        } catch (Throwable ignored) {
                            /* ignore */
                        }
                    }
                    if (firstDone.compareAndSet(false, true)) firstReport.countDown();
                }
            };
            callback = cb;
            try {
                register(cm, cb, handler);
            } catch (Throwable e) {
                Log.w(TAG, "register network callback", e);
                callback = null;
                firstDone.set(true);
                firstReport.countDown();
            }
            boolean reported = false;
            try {
                reported = firstReport.await(REGISTER_WAIT_MS, TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            if (!reported) {
                // Fallback for devices that did not deliver onAvailable in time.
                Network net = dnsNetwork();
                if (net != null) {
                    currentNetwork = net;
                    synchronized (reportLock) {
                        report(cm, net, listener);
                    }
                }
            }
        }

        void close() {
            stop();
        }

        private void stop() {
            ConnectivityManager.NetworkCallback cb = callback;
            callback = null;
            currentNetwork = null;
            if (cb != null) {
                try {
                    ConnectivityManager cm = connectivity();
                    if (cm != null) cm.unregisterNetworkCallback(cb);
                } catch (Throwable ignored) {
                    /* ignore */
                }
            }
            HandlerThread ht = thread;
            thread = null;
            if (ht != null) {
                try {
                    ht.quitSafely();
                } catch (Throwable ignored) {
                    /* ignore */
                }
            }
        }
    }

    private static void register(ConnectivityManager cm, ConnectivityManager.NetworkCallback cb, Handler handler) {
        NetworkRequest request = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_RESTRICTED)
                .build();
        if (Build.VERSION.SDK_INT >= 31) {
            cm.registerBestMatchingNetworkCallback(request, cb, handler);
        } else if (Build.VERSION.SDK_INT >= 28) {
            cm.requestNetwork(request, cb, handler);
        } else if (Build.VERSION.SDK_INT >= 26) {
            cm.registerDefaultNetworkCallback(cb, handler);
        } else {
            cm.registerDefaultNetworkCallback(cb);
        }
    }
}
