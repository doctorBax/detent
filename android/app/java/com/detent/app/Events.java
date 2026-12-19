package com.detent.app;

import org.json.JSONObject;

/** Fan-out of native events (VPN state, HTTP results, probe results) to the WebView JS layer. */
final class Events {
    interface Sink {
        void emit(String type, String json);
    }

    static volatile Sink sink;

    private Events() {}

    static void emit(String type, JSONObject payload) {
        Sink s = sink;
        if (s != null) {
            try {
                s.emit(type, payload.toString());
            } catch (Throwable ignored) {
                /* webview gone */
            }
        }
    }
}
