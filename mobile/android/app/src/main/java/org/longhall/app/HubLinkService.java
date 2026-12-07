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
    /** 0.26.19: the watchdog's view of the worker - which worker is current, when its request started, when it last moved */
    private volatile int generation;
    private volatile long pollStartedAt = -1, beatAt = -1;
    private final Runnable watch = this::watch;
    private boolean woken;
    private Thread worker;
    private LinkPoller poller;
    private String foregroundText;
    private ConnectivityManager.NetworkCallback networkCallback;
    private Network network;
    private boolean networkSeen;

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        // 0.26.16: opening the app (and every app request while the link waits) starts the service again; a link that is
        // already connected keeps "connected" instead of showing "Connecting…" until the next long-poll ends (up to 50 s)
        boolean live = running && HubLink.connected() && foregroundText != null;
        // 0.26.19: a refused startForeground on a link that already runs in the foreground no longer stops it (0.26.16
        // stopped the service then, and the phone got no alert until Longhall was opened again)
        boolean healthy = running && worker != null && worker.isAlive();
        if (!showForeground(live ? foregroundText : "Connecting…") && !healthy) { stopSelf(); return START_NOT_STICKY; }
        if (!HubLink.enabled(this) || !new CredentialStore(this).hasCredential()) { stopSelf(); return START_NOT_STICKY; }
        if (poller == null) poller = new LinkPoller(this);
        if (!healthy) {
            running = true;
            if (networkCallback == null) registerNetwork();
            startWorker();
        } else {
            main.post(recheck);
            if (!HubLink.connected()) reconnectNow();
        }
        main.removeCallbacks(watch);
        main.postDelayed(watch, LinkWatchdog.WATCH_MS);
        return START_STICKY;
    }

    /** 0.26.19: a new worker; an older one still blocked somewhere exits as soon as it wakes (its generation is gone). */
    private void startWorker() {
        final int gen = ++generation;
        HttpsURLConnection c = inFlight;
        if (c != null) { abortRequested = true; c.disconnect(); }
        pollStartedAt = -1; beatAt = SystemClock.elapsedRealtime();
        worker = new Thread(() -> loop(gen), "longhall-link-" + gen);
        worker.start();
    }

    /** 0.26.19: every WATCH_MS - a dead or stuck worker is replaced, so the link never stays down without a sound. */
    private void watch() {
        if (!running) return;
        long now = SystemClock.elapsedRealtime();
        Thread w = worker;
        if (LinkWatchdog.stuck(w != null && w.isAlive(), now, pollStartedAt, beatAt)) {
            HubLink.setStatus(this, false, "The live connection stalled; Longhall restarted it.");
            updateForeground("Reconnecting…");
            synchronized (wake) { woken = true; wake.notifyAll(); }
            startWorker();
        }
        main.postDelayed(watch, LinkWatchdog.WATCH_MS);
    }

    /**
     * Every start command must call startForeground (Android kills the app when a startForegroundService is not followed
     * by it within seconds). 0.26.16: no shortcut when the text is unchanged - the 0.26.11 wake-up starts the service
     * every few seconds while the link waits, and a second start with the same "Connecting…" skipped the call.
     */
    private boolean showForeground(String text) {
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
    private void updateForeground(String text) { updateForeground(text, false); }
    /** 0.26.11: `force` posts the text even when it should already show (a stale "Reconnecting…" stayed on a live link). */
    private void updateForeground(String text, boolean force) {
        if (!running) return; // 0.26.19: never re-post the notification of a stopped link
        if (!force && text.equals(foregroundText)) return;
        foregroundText = text;
        NotificationManager m = getSystemService(NotificationManager.class);
        m.notify(DeviceNotifications.CONNECTION_ID, DeviceNotifications.connection(this, text));
    }

    private void loop(int gen) {
        Backoff backoff = new Backoff();
        CredentialStore store = new CredentialStore(this);
        String host = null;
        while (running && gen == generation) {
          try {
            if (!HubLink.enabled(this) || !store.hasCredential()) break;
            long started = SystemClock.elapsedRealtime();
            pollStartedAt = started;
            JSONObject credential = null;
            LinkPoller.Outcome outcome;
            try {
                credential = store.read();
                if (host == null) host = new URI(credential.getString("hubUrl")).getHost();
                // 0.26.9: while not connected the hub answers at once, so the notification says "connected" as soon as the
                // hub is back, not after a whole long-poll (up to 50 s of "Reconnecting…" with a working connection)
                outcome = poller.poll(credential, url -> { var c = (HttpsURLConnection) url.openConnection(); inFlight = c; return c; }, started, HubLink.connected() ? LinkPoller.WAIT_SEC : 0);
            } catch (Exception e) {
                outcome = new LinkPoller.Outcome(LinkPoller.Status.ERROR, e instanceof IllegalStateException || e instanceof IllegalArgumentException ? e.getMessage() : "Cannot reach the hub.", -1);
            } finally { inFlight = null; pollStartedAt = -1; beatAt = SystemClock.elapsedRealtime(); }
            if (!running || gen != generation) break;
            if (outcome.status == LinkPoller.Status.UNAUTHORIZED) {
                if (credential != null && store.clearIfCurrent(credential)) HubLink.reset(this);
                break;
            }
            if (outcome.status == LinkPoller.Status.OK) {
                backoff.reset();
                HubLink.setStatus(this, true, null);
                final String text = "Longhall connected to " + host;
                main.post(() -> updateForeground(text, true));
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
          } catch (Throwable t) {
            // 0.26.19: nothing ends the loop but a stop, an unpairing or a newer worker
            pollStartedAt = -1; beatAt = SystemClock.elapsedRealtime();
            HubLink.setStatus(this, false, "The live connection hit an error; retrying.");
            pause(backoff.next());
          }
        }
        if (gen != generation) return; // replaced by the watchdog: the new worker owns the service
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
        beatAt = SystemClock.elapsedRealtime();
        if (Thread.interrupted()) { /* 0.26.19: a stray interrupt must not turn the pauses into a busy loop */ }
        synchronized (wake) {
            long end = SystemClock.elapsedRealtime() + ms;
            while (running && !woken) {
                long left = end - SystemClock.elapsedRealtime();
                if (left <= 0) break;
                try { wake.wait(left); } catch (InterruptedException e) { break; }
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
        generation++;
        reconnectNow();
        main.removeCallbacksAndMessages(null);
        if (networkCallback != null) try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkCallback); } catch (RuntimeException ignored) {}
        HubLink.setStatus(this, false, null);
        super.onDestroy();
    }
}
