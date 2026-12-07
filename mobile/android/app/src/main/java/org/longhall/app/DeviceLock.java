package org.longhall.app;

/**
 * Foreground access to the paired hub. Mode (0.25.3, set in Settings, default "never"):
 * "always" - leaving the app locks it and invalidates in-flight foreground responses;
 * "grace"  - it locks only after GRACE_MS in the background;
 * "never"  - no app lock (the phone's own screen lock protects it). Every response is still confirmed in the app.
 */
final class DeviceLock {
    static final String ALWAYS = "always", GRACE = "grace", NEVER = "never";
    static final long GRACE_MS = 5 * 60_000L;
    private boolean foreground, unlocked;
    private long epoch, backgroundAt = -1;
    private String mode = NEVER;

    static String validMode(String m) { return ALWAYS.equals(m) || GRACE.equals(m) || NEVER.equals(m) ? m : null; }
    synchronized String mode() { return mode; }
    synchronized void setMode(String m) { String v = validMode(m); if (v != null) mode = v; }
    /** Leaving the app locks it at once (only in "always"). */
    synchronized boolean locksOnLeave() { return ALWAYS.equals(mode); }

    /** Back in the foreground. Returns true when this resume locked the app ("grace" expired). */
    synchronized boolean resume(long now) {
        foreground = true;
        boolean expired = GRACE.equals(mode) && unlocked && backgroundAt >= 0 && now - backgroundAt > GRACE_MS;
        if (expired) { unlocked = false; epoch++; }
        backgroundAt = -1;
        return expired;
    }
    synchronized void resume() { resume(System.currentTimeMillis()); }
    /** The app went to the background without locking ("grace" and "never"). */
    synchronized void background(long now) { foreground = false; if (backgroundAt < 0) backgroundAt = now; }
    /** Locks now: a paused app loses access and in-flight foreground responses become invalid. */
    synchronized void pause() { foreground = false; unlocked = false; backgroundAt = -1; epoch++; }
    synchronized boolean unlock() { unlocked = foreground; return unlocked; }
    synchronized boolean isUnlocked() { return foreground && (unlocked || NEVER.equals(mode)); }
    synchronized long ticket() { return epoch; }
    synchronized boolean accepts(long ticket) { return isUnlocked() && ticket == epoch; }
    synchronized void invalidate() { epoch++; }
    /** Android pauses an activity before delivering a new intent. For our own notification tap this restores the unlocked state; earlier tickets stay invalid. */
    synchronized void restoreAfterNewIntent() { foreground = true; unlocked = true; }
}
