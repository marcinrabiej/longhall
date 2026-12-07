package org.longhall.app;

/** Exponential reconnect delay: 2 s, 4 s, 8 s ... capped at 60 s; reset after a successful poll. */
final class Backoff {
    // 0.26.16: at most 30 s (was 60 s): after a hub restart "Reconnecting…" stayed up to a minute
    static final long MIN_MS = 2000, MAX_MS = 30000;
    private int failures;
    synchronized long next() {
        long delay = Math.min(MAX_MS, MIN_MS << Math.min(failures, 5));
        failures++;
        return delay;
    }
    synchronized void reset() { failures = 0; }
    synchronized int failures() { return failures; }
}
