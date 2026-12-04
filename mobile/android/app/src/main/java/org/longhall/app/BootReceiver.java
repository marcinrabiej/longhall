package org.longhall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Restarts the live link after boot and after the app was updated, only when the user enabled it and the device is paired. */
public final class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        if (HubLink.enabled(context) && new CredentialStore(context).hasCredential()) HubLink.start(context);
    }
}
