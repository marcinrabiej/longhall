package org.longhall.app;

/** First read establishes a baseline instead of replaying historical notifications. */
final class NotificationCursor {
    static boolean isNew(long id, long previous) { return previous >= 0 && id > previous; }
    /** Next `after` value. A cursor below the stored one means the hub's notice log restarted: re-baseline without replay. */
    static long next(long previous, long cursor) {
        if (cursor < 0) return previous;
        if (previous < 0 || cursor < previous) return cursor;
        return Math.max(previous, cursor);
    }
}
