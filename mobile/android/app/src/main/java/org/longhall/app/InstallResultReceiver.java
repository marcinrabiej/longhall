package org.longhall.app;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import androidx.core.content.IntentCompat;

/** PackageInstaller status for the self-update session. Not exported: only the system installer reaches it through our PendingIntent. */
public final class InstallResultReceiver extends BroadcastReceiver {
    static volatile boolean appVisible;
    @Override public void onReceive(Context context, Intent intent) {
        if (!AppUpdater.ACTION_INSTALL_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent.class);
            if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (appVisible) {
                try { context.startActivity(confirm); return; } catch (RuntimeException ignored) { /* fall back to a notification */ }
            }
            PendingIntent tap = PendingIntent.getActivity(context, "install-confirm".hashCode(), confirm, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            DeviceNotifications.postInstallMessage(context, "Longhall update is ready", "Tap to install the update.", tap);
        } else if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_FAILURE_ABORTED) {
            DeviceNotifications.postInstallMessage(context, "Longhall update was not installed", "Open Longhall and try again.", null);
        }
    }
}
