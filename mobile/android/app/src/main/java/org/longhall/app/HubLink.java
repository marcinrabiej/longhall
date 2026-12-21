package org.longhall.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.security.SecureRandom;
import java.util.HashSet;
import java.util.Set;

/** Settings and live status of the background hub link (the foreground service). */
final class HubLink {
    static final int DEFAULT_DELAY_SEC = 30, MAX_DELAY_SEC = 3600;
    interface Listener { void changed(JSONObject state); }
    private static volatile Listener listener;
    private static volatile boolean connected;
    private static volatile String lastError;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("longhall-link", Context.MODE_PRIVATE); }
    static boolean enabled(Context c) { return prefs(c).getBoolean("enabled", false); }
    static int delaySec(Context c) { return prefs(c).getInt("delaySec", DEFAULT_DELAY_SEC); }
    /** 0.25.5: "a session finished its turn" alerts, off by default (only what waits for a decision alerts). */
    static boolean doneNotices(Context c) { return prefs(c).getBoolean("doneNotices", false); }
    static void setDoneNotices(Context c, boolean on) { prefs(c).edit().putBoolean("doneNotices", on).apply(); }
    /** 0.26.4: hold alerts while the web panel had input in the last N seconds (0 = off); on by default, 60 s (30 s before 0.28.9: reading a long answer without touching the panel counted as away). */
    static final int DEFAULT_DESK_QUIET_SEC = 60;
    static int deskQuietSec(Context c) { return prefs(c).getInt("deskQuietSec", DEFAULT_DESK_QUIET_SEC); }
    static void setDeskQuietSec(Context c, int sec) { prefs(c).edit().putInt("deskQuietSec", Math.max(0, Math.min(MAX_DELAY_SEC, sec))).apply(); }

    /** Stores the settings. Turning the link on clears the notice cursor so the first poll sets a baseline. */
    static void store(Context c, boolean enabled, Integer delaySec) {
        SharedPreferences.Editor edit = prefs(c).edit();
        if (enabled && !enabled(c)) edit.remove("cursor").remove("posted");
        edit.putBoolean("enabled", enabled);
        if (delaySec != null) edit.putInt("delaySec", Math.max(0, Math.min(MAX_DELAY_SEC, delaySec)));
        edit.commit();
    }
    static void configure(Context c, boolean enabled, Integer delaySec) {
        boolean was = enabled(c);
        store(c, enabled, delaySec);
        if (enabled) start(c);
        else { stop(c); if (was) DeviceNotifications.cancelAlerts(c); setStatus(c, false, null); }
    }
    static void start(Context c) {
        try { ContextCompat.startForegroundService(c, new Intent(c, HubLinkService.class).setAction(HubLinkService.ACTION_RECONFIGURE)); }
        catch (RuntimeException e) { setStatus(c, false, "Android did not allow the live connection to start. Open Longhall."); }
    }
    static void stop(Context c) { c.stopService(new Intent(c, HubLinkService.class)); }
    /** Unpaired, 401 or forgotten: stop the link and remove every local alert and setting. */
    static void reset(Context c) {
        stop(c);
        prefs(c).edit().remove("enabled").remove("cursor").remove("posted").remove("alerted").remove("notifiedVersionCode").remove("lastUpdateCheck").commit();
        DeviceNotifications.reset(c);
        setStatus(c, false, null);
    }

    static long cursor(Context c) { return prefs(c).getLong("cursor", -1); }
    static void saveCursor(Context c, long cursor) { prefs(c).edit().putLong("cursor", cursor).apply(); }
    static Set<String> posted(Context c) { return new HashSet<>(prefs(c).getStringSet("posted", new HashSet<>())); }
    static void savePosted(Context c, Set<String> keys) { prefs(c).edit().putStringSet("posted", new HashSet<>(keys)).apply(); }
    /** 0.25.6: keys that already rang, oldest first (newline-separated; keys never contain a newline). */
    static java.util.List<String> alerted(Context c) {
        java.util.List<String> out = new java.util.ArrayList<>();
        for (String k : prefs(c).getString("alerted", "").split("\n")) if (!k.isEmpty()) out.add(k);
        return out;
    }
    static void saveAlerted(Context c, java.util.List<String> keys) { prefs(c).edit().putString("alerted", String.join("\n", keys)).apply(); }
    static long lastUpdateCheck(Context c) { return prefs(c).getLong("lastUpdateCheck", 0); }
    static void markUpdateCheck(Context c, long now) { prefs(c).edit().putLong("lastUpdateCheck", now).apply(); }
    /** Returns true once per newer versionCode. */
    static boolean claimUpdateNotice(Context c, long versionCode) {
        synchronized (HubLink.class) {
            if (prefs(c).getLong("notifiedVersionCode", 0) >= versionCode) return false;
            prefs(c).edit().putLong("notifiedVersionCode", versionCode).apply();
            return true;
        }
    }
    /** Random value only this app knows; notification taps carry it so other apps cannot fake an "open session" intent. */
    static String intentKey(Context c) {
        synchronized (HubLink.class) {
            String key = prefs(c).getString("intentKey", null);
            if (key == null) {
                byte[] bytes = new byte[16]; new SecureRandom().nextBytes(bytes);
                key = HubTransport.hex(bytes);
                prefs(c).edit().putString("intentKey", key).commit();
            }
            return key;
        }
    }

    static boolean batteryExempt(Context c) {
        PowerManager power = c.getSystemService(PowerManager.class);
        return power != null && power.isIgnoringBatteryOptimizations(c.getPackageName());
    }
    static boolean connected() { return connected; }
    static void setListener(Listener l) { listener = l; }
    static void clearListener(Listener l) { if (listener == l) listener = null; }
    static void setStatus(Context c, boolean isConnected, String error) {
        boolean changed = connected != isConnected || !java.util.Objects.equals(lastError, error);
        connected = isConnected; lastError = error;
        Listener l = listener;
        if (changed && l != null) l.changed(state(c));
    }
    static void notifyChanged(Context c) { Listener l = listener; if (l != null) l.changed(state(c)); }
    /** `{ enabled, connected, lastError, batteryExempt, delaySec }` */
    static JSONObject state(Context c) {
        try {
            boolean on = enabled(c);
            return new JSONObject().put("enabled", on).put("connected", on && connected).put("lastError", lastError == null ? JSONObject.NULL : lastError)
                .put("batteryExempt", batteryExempt(c)).put("delaySec", delaySec(c)).put("doneNotices", doneNotices(c)).put("deskQuietSec", deskQuietSec(c));
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
}
