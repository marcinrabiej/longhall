package org.longhall.app;

import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import androidx.core.app.ServiceCompat;
import org.json.JSONObject;
import java.net.URI;
import javax.net.ssl.HttpsURLConnection;

/**
 * Foreground service holding the live link to the paired hub: a loop of read-only attention long-polls.
 * It never sends messages or responses. Stops when disabled, unpaired or rejected with 401.
 */
public final class HubLinkService extends Service {
    static final String ACTION_RECONFIGURE = "org.longhall.app.LINK_RECONFIGURE";
    private static final long DAY_MS = 24L * 60 * 60 * 1000, MIN_CYCLE_MS = 2000;
    private final Object wake = new Object();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable recheck = this::recheck;
    private volatile boolean running, abortRequested;
    private volatile HttpsURLConnection inFlight;
    private boolean woken;
    private Thread worker;
    private LinkPoller poller;
    private String foregroundText;
    private ConnectivityManager.NetworkCallback networkCallback;
    private Network network;
    private boolean networkSeen;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!showForeground("Connecting…")) { stopSelf(); return START_NOT_STICKY; }
        if (!HubLink.enabled(this) || !new CredentialStore(this).hasCredential()) { stopSelf(); return START_NOT_STICKY; }
        if (poller == null) poller = new LinkPoller(this);
        if (worker == null || !running) {
            running = true;
            if (networkCallback == null) registerNetwork();
            worker = new Thread(this::loop, "longhall-link");
            worker.start();
        } else {
            main.post(recheck);
            if (!HubLink.connected()) reconnectNow();
        }
        return START_STICKY;
    }

    private boolean showForeground(String text) {
        if (text.equals(foregroundText)) return true;
        try {
            ServiceCompat.startForeground(this, DeviceNotifications.CONNECTION_ID, DeviceNotifications.connection(this, text),
                android.os.Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0);
            foregroundText = text;
            return true;
        } catch (RuntimeException e) {
            // E.g. ForegroundServiceStartNotAllowedException when Android refuses a background start.
            HubLink.setStatus(this, false, "Android did not allow the live connection to start. Open Longhall.");
            return false;
        }
    }
    private void updateForeground(String text) {
        if (text.equals(foregroundText)) return;
        foregroundText = text;
        NotificationManager m = getSystemService(NotificationManager.class);
        m.notify(DeviceNotifications.CONNECTION_ID, DeviceNotifications.connection(this, text));
    }

    private void loop() {
        Backoff backoff = new Backoff();
        CredentialStore store = new CredentialStore(this);
        String host = null;
        while (running) {
            if (!HubLink.enabled(this) || !store.hasCredential()) break;
            long started = SystemClock.elapsedRealtime();
            JSONObject credential = null;
            LinkPoller.Outcome outcome;
            try {
                credential = store.read();
                if (host == null) host = new URI(credential.getString("hubUrl")).getHost();
                outcome = poller.poll(credential, url -> { var c = (HttpsURLConnection) url.openConnection(); inFlight = c; return c; }, started);
            } catch (Exception e) {
                outcome = new LinkPoller.Outcome(LinkPoller.Status.ERROR, e instanceof IllegalStateException || e instanceof IllegalArgumentException ? e.getMessage() : "Cannot reach the hub.", -1);
            } finally { inFlight = null; }
            if (!running) break;
            if (outcome.status == LinkPoller.Status.UNAUTHORIZED) {
                if (credential != null && store.clearIfCurrent(credential)) HubLink.reset(this);
                break;
            }
            if (outcome.status == LinkPoller.Status.OK) {
                backoff.reset();
                HubLink.setStatus(this, true, null);
                final String text = "Longhall connected to " + host;
                main.post(() -> updateForeground(text));
                scheduleRecheck(outcome.nextCheckAt);
                dailyUpdateCheck(credential);
                long elapsed = SystemClock.elapsedRealtime() - started;
                if (elapsed < MIN_CYCLE_MS) pause(MIN_CYCLE_MS - elapsed);
                continue;
            }
            if (abortRequested) { abortRequested = false; continue; }
            HubLink.setStatus(this, false, outcome.error);
            main.post(() -> updateForeground("Reconnecting…"));
            pause(backoff.next());
        }
        running = false;
        final Thread self = Thread.currentThread();
        main.post(() -> { if (worker == self) { worker = null; stopSelf(); } });
    }

    private void dailyUpdateCheck(JSONObject credential) {
        long now = System.currentTimeMillis(), last = HubLink.lastUpdateCheck(this);
        if (last > 0 && last <= now && now - last < DAY_MS) return;
        HubLink.markUpdateCheck(this, now);
        try {
            AppUpdater.Offer offer = AppUpdater.fetch(credential.getString("hubUrl"), HubTransport.PLATFORM);
            if (offer != null) AppUpdater.notifyIfNewer(this, offer.version, offer.versionCode);
        } catch (Exception ignored) { /* next day */ }
    }

    private void scheduleRecheck(long at) {
        main.removeCallbacks(recheck);
        if (at >= 0) main.postDelayed(recheck, Math.max(0, at - SystemClock.elapsedRealtime()));
    }
    private void recheck() {
        if (!running || poller == null) return;
        scheduleRecheck(poller.recheck(SystemClock.elapsedRealtime()));
    }

    private void pause(long ms) {
        synchronized (wake) {
            long end = SystemClock.elapsedRealtime() + ms;
            while (running && !woken) {
                long left = end - SystemClock.elapsedRealtime();
                if (left <= 0) break;
                try { wake.wait(left); } catch (InterruptedException e) { Thread.currentThread().interrupt(); return; }
            }
            woken = false;
        }
    }
    /** New network: drop the current long-poll (its socket may be dead) and reconnect without backoff. */
    private void reconnectNow() {
        synchronized (wake) { woken = true; wake.notifyAll(); }
        HttpsURLConnection c = inFlight;
        if (c != null) { abortRequested = true; c.disconnect(); }
    }
    private void registerNetwork() {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) {
                boolean changed;
                synchronized (HubLinkService.this) { changed = networkSeen && !n.equals(network); networkSeen = true; network = n; }
                if (changed) reconnectNow();
            }
            @Override public void onLost(Network n) { synchronized (HubLinkService.this) { if (n.equals(network)) network = null; } }
        };
        try { cm.registerDefaultNetworkCallback(networkCallback); } catch (RuntimeException e) { networkCallback = null; }
    }

    @Override public void onDestroy() {
        running = false;
        reconnectNow();
        main.removeCallbacksAndMessages(null);
        if (networkCallback != null) try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback); } catch (RuntimeException ignored) {}
        HubLink.setStatus(this, false, null);
        super.onDestroy();
    }
}
