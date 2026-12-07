package org.longhall.app;

/**
 * 0.26.19 (owner, 7.12: "Connecting…" for good, no alerts): the live link must never stay down silently. The hub saw no
 * request from the phone for over ten minutes while the notification said "Connecting…" - a dead or stuck worker thread
 * was never replaced (a start command only woke it). The service checks its worker with this every WATCH_MS.
 */
final class LinkWatchdog {
    static final long WATCH_MS = 30_000;
    /** A request may take the read timeout plus a connect and DNS margin; then the worker counts as stuck. */
    static final long POLL_LIMIT_MS = LinkPoller.READ_TIMEOUT_MS + 25_000;
    /** Between requests the worker only pauses (backoff at most Backoff.MAX_MS, a short cycle pause otherwise). */
    static final long IDLE_LIMIT_MS = Backoff.MAX_MS + 30_000;

    private LinkWatchdog() {}

    /**
     * `pollStartedAt` - monotonic start of the request in flight, or -1 between requests; `beatAt` - the last time the
     * worker did anything (a request ended, a pause began).
     */
    static boolean stuck(boolean alive, long now, long pollStartedAt, long beatAt) {
        if (!alive) return true;
        if (pollStartedAt >= 0) return now - pollStartedAt > POLL_LIMIT_MS;
        return beatAt >= 0 && now - beatAt > IDLE_LIMIT_MS;
    }
}
