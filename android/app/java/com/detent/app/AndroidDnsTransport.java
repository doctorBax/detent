package com.detent.app;

import android.net.DnsResolver;
import android.net.Network;
import android.os.Build;
import android.os.CancellationSignal;
import android.system.ErrnoException;
import android.system.OsConstants;
import android.util.Log;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import io.nekohasekai.libbox.ExchangeContext;
import io.nekohasekai.libbox.Func;
import io.nekohasekai.libbox.LocalDNSTransport;

/**
 * Platform DNS resolver for libbox's {@code local} DNS transport (config {@code type: "local"}).
 *
 * Without it sing-box falls back to /etc/resolv.conf, which does not exist on Android, so every
 * lookup would be sent to 127.0.0.1:53 and fail. This transport resolves through the system
 * resolver on the underlying (non-VPN) network: android.net.DnsResolver on Android 10+ and
 * Network.getAllByName below that. Lookup-only mode (raw() == false) is enough: libbox only asks
 * the platform transport for A/AAAA records.
 */
final class AndroidDnsTransport implements LocalDNSTransport {
    static final AndroidDnsTransport INSTANCE = new AndroidDnsTransport();

    private static final String TAG = "DetentDns";
    private static final int RCODE_NOERROR = 0;
    private static final int RCODE_SERVFAIL = 2;
    private static final int RCODE_NXDOMAIN = 3;
    private static final long LOOKUP_TIMEOUT_MS = 12000;

    private static final Executor EXECUTOR = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "detent-dns-cb");
        t.setDaemon(true);
        return t;
    });

    private AndroidDnsTransport() {}

    @Override
    public boolean raw() {
        return false;
    }

    @Override
    public void exchange(ExchangeContext ctx, byte[] message) throws Exception {
        // Never called while raw() is false.
        ctx.errorCode(RCODE_SERVFAIL);
    }

    @Override
    public void lookup(ExchangeContext ctx, String network, String domain) throws Exception {
        final boolean want4 = network != null && network.endsWith("4");
        final boolean want6 = network != null && network.endsWith("6");
        if (domain == null || domain.isEmpty()) {
            ctx.errorCode(RCODE_NXDOMAIN);
            return;
        }
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                lookupWithDnsResolver(ctx, domain, want4, want6);
            } else {
                lookupWithInetAddress(ctx, domain, want4, want6);
            }
        } catch (Throwable e) {
            Log.w(TAG, "lookup " + domain, e);
            try {
                ctx.errorCode(RCODE_SERVFAIL);
            } catch (Throwable ignored) {
                /* ignore */
            }
        }
    }

    private static String cleanAddress(InetAddress address) {
        if (address == null) return null;
        String host = address.getHostAddress();
        if (host == null) return null;
        int pct = host.indexOf('%');
        if (pct >= 0) host = host.substring(0, pct);
        return host.isEmpty() ? null : host;
    }

    private static boolean accepts(String host, boolean want4, boolean want6) {
        boolean is4 = host.indexOf(':') < 0;
        if (want4 && !is4) return false;
        if (want6 && is4) return false;
        return true;
    }

    private static String join(List<String> addresses) {
        StringBuilder sb = new StringBuilder();
        for (String a : addresses) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(a);
        }
        return sb.toString();
    }

    private void lookupWithInetAddress(ExchangeContext ctx, String domain, boolean want4, boolean want6) throws Exception {
        Network net = AndroidNet.dnsNetwork();
        try {
            InetAddress[] all = net != null ? net.getAllByName(domain) : InetAddress.getAllByName(domain);
            List<String> out = new ArrayList<>();
            if (all != null) {
                for (InetAddress a : all) {
                    String h = cleanAddress(a);
                    if (h != null && accepts(h, want4, want6)) out.add(h);
                }
            }
            if (out.isEmpty()) ctx.errorCode(RCODE_NXDOMAIN);
            else ctx.success(join(out));
        } catch (UnknownHostException e) {
            ctx.errorCode(RCODE_NXDOMAIN);
        }
    }

    private void lookupWithDnsResolver(ExchangeContext ctx, final String domain, final boolean want4, final boolean want6) throws Exception {
        final Network net = AndroidNet.dnsNetwork();
        if (net == null) {
            ctx.errorCode(RCODE_SERVFAIL);
            return;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<List<String>> addresses = new AtomicReference<>();
        final AtomicInteger rcode = new AtomicInteger(0);
        final AtomicInteger errno = new AtomicInteger(0);
        final DnsResolver.Callback<Collection<InetAddress>> callback = new DnsResolver.Callback<Collection<InetAddress>>() {
            @Override
            public void onAnswer(Collection<InetAddress> answer, int rcodeIn) {
                List<String> out = new ArrayList<>();
                if (answer != null) {
                    for (InetAddress a : answer) {
                        String h = cleanAddress(a);
                        if (h != null && accepts(h, want4, want6)) out.add(h);
                    }
                }
                addresses.set(out);
                rcode.set(rcodeIn);
                latch.countDown();
            }

            @Override
            public void onError(DnsResolver.DnsException error) {
                Throwable cause = error != null ? error.getCause() : null;
                if (cause instanceof ErrnoException) {
                    errno.set(((ErrnoException) cause).errno);
                } else {
                    rcode.set(RCODE_SERVFAIL);
                }
                latch.countDown();
            }
        };
        final CancellationSignal signal = new CancellationSignal();
        try {
            ctx.onCancel(new Func() {
                @Override
                public void invoke() {
                    try {
                        signal.cancel();
                    } catch (Throwable ignored) {
                        /* ignore */
                    }
                }
            });
        } catch (Throwable ignored) {
            /* cancellation is optional */
        }
        DnsResolver resolver = DnsResolver.getInstance();
        int flags = DnsResolver.FLAG_NO_RETRY;
        if (want4) {
            resolver.query(net, domain, DnsResolver.TYPE_A, flags, EXECUTOR, signal, callback);
        } else if (want6) {
            resolver.query(net, domain, DnsResolver.TYPE_AAAA, flags, EXECUTOR, signal, callback);
        } else {
            resolver.query(net, domain, flags, EXECUTOR, signal, callback);
        }
        if (!latch.await(LOOKUP_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
            try {
                signal.cancel();
            } catch (Throwable ignored) {
                /* ignore */
            }
            ctx.errnoCode(OsConstants.ETIMEDOUT);
            return;
        }
        if (errno.get() != 0) {
            ctx.errnoCode(errno.get());
            return;
        }
        int rc = rcode.get();
        if (rc != RCODE_NOERROR) {
            ctx.errorCode(rc);
            return;
        }
        List<String> out = addresses.get();
        ctx.success(out != null ? join(out) : "");
    }
}
