package com.detent.app;

import android.content.Context;
import android.os.Build;

import org.json.JSONObject;

import java.io.File;

import io.nekohasekai.libbox.Libbox;
import io.nekohasekai.libbox.SetupOptions;

/** One-time libbox (sing-box) initialisation: working dirs, log ring size, crash report source. */
final class LibboxInit {
    private static boolean done = false;

    private LibboxInit() {}

    static synchronized void ensure(Context ctx) throws Exception {
        if (done) return;
        AndroidNet.init(ctx);
        File files = ctx.getFilesDir();
        File cache = ctx.getCacheDir();
        File work = new File(files, "libbox");
        //noinspection ResultOfMethodCallIgnored
        work.mkdirs();
        SetupOptions o = new SetupOptions();
        o.setBasePath(files.getAbsolutePath());
        o.setWorkingPath(work.getAbsolutePath());
        o.setTempPath(cache.getAbsolutePath());
        int sdk = Build.VERSION.SDK_INT;
        // Same workaround SFA applies for go.dev/issue/68760 (Android N..N_MR1 and P+).
        o.setFixAndroidStack(sdk >= 28 || (sdk >= 24 && sdk <= 25));
        o.setCommandServerListenPort(0);
        o.setCommandServerSecret("");
        o.setLogMaxLines(1000);
        o.setDebug(false);
        o.setCrashReportSource("Detent");
        o.setAppVersion("1");
        o.setAppMarketingVersion("0.1.0");
        o.setOomKillerEnabled(false);
        o.setOomKillerDisabled(true);
        o.setOomMemoryLimit(0);
        o.setPowerReportEnabled(false);
        JSONObject meta = new JSONObject();
        meta.put("os", "Android " + Build.VERSION.RELEASE);
        meta.put("sdk", sdk);
        meta.put("manufacturer", Build.MANUFACTURER);
        meta.put("model", Build.MODEL);
        o.setPlatformMetadata(meta.toString());
        Libbox.setup(o);
        done = true;
    }

    static String coreVersion() {
        try {
            String v = Libbox.version();
            return v == null || v.isEmpty() ? "1.14.9" : v;
        } catch (Throwable e) {
            return "1.14.9";
        }
    }
}
