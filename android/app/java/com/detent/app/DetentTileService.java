package com.detent.app;

import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

/** Quick Settings tile: shows VPN state and toggles the connection through the main activity. */
public class DetentTileService extends TileService {
    static void requestUpdate(Context ctx) {
        try {
            TileService.requestListeningState(ctx, new ComponentName(ctx, DetentTileService.class));
        } catch (Throwable ignored) {
            /* tile not available on this device/ROM */
        }
    }

    private void refresh() {
        Tile t = getQsTile();
        if (t == null) return;
        boolean active = DetentVpnService.isRunning();
        t.setState(active ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        t.setLabel("Detent");
        if (Build.VERSION.SDK_INT >= 29) {
            t.setSubtitle(active ? "Подключено" : "Отключено");
        }
        t.updateTile();
    }

    @Override
    public void onStartListening() {
        super.onStartListening();
        refresh();
    }

    @Override
    public void onClick() {
        super.onClick();
        unlockAndRun(() -> {
            try {
                Intent i = new Intent(this, MainActivity.class);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                i.putExtra(MainActivity.EXTRA_TILE_TOGGLE, true);
                if (Build.VERSION.SDK_INT >= 34) {
                    PendingIntent pi = PendingIntent.getActivity(
                            this, 1, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                    startActivityAndCollapse(pi);
                } else {
                    startActivityAndCollapse(i);
                }
            } catch (Throwable ignored) {
                /* ignore */
            }
        });
    }
}
