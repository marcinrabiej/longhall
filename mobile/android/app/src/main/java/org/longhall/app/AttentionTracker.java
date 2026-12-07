package org.longhall.app;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Decides which waiting items alert now, which wait for their delay and which alerts to cancel. Pure Java. */
final class AttentionTracker {
    static final class Item {
        final String key, kind, machine, sessionId, session, tool, title;
        /** 0.25.5: the decision as one question, and up to three answers ({label, path, body}) for notification buttons */
        final String text; final org.json.JSONArray actions;
        Item(String key, String kind, String machine, String sessionId, String session, String tool, String title) { this(key, kind, machine, sessionId, session, tool, title, "", null); }
        Item(String key, String kind, String machine, String sessionId, String session, String tool, String title, String text, org.json.JSONArray actions) {
            this.key = key; this.kind = kind; this.machine = machine; this.sessionId = sessionId; this.session = session; this.tool = tool; this.title = title;
            this.text = text == null ? "" : text; this.actions = actions == null ? new org.json.JSONArray() : actions;
        }
    }
    /** 0.25.6: an item missing from the hub's list stays on the phone this long (a machine reconnecting drops its items for a moment). */
    static final long CANCEL_GRACE_MS = 20_000;
    /** How many alerted keys the phone remembers, so an item that comes back never rings again. */
    static final int ALERTED_LIMIT = 500;
    static final class Plan {
        final List<Item> post = new ArrayList<>();
        /** Keys in `post` that alerted before: posted again without sound, vibration or a heads-up. */
        final Set<String> quiet = new HashSet<>();
        final List<String> cancel = new ArrayList<>();
        /** Monotonic time of the next item that becomes due, or -1. */
        long nextCheckAt = -1;
        boolean changed() { return !post.isEmpty() || !cancel.isEmpty(); }
    }
    private final Map<String, Long> firstSeen = new HashMap<>();
    private final Set<String> posted = new HashSet<>();
    private final Map<String, Long> missingSince = new HashMap<>();
    private final LinkedHashSet<String> alerted = new LinkedHashSet<>();
    private List<Item> current = new ArrayList<>();

    AttentionTracker(Collection<String> alreadyPosted) { this(alreadyPosted, null); }
    AttentionTracker(Collection<String> alreadyPosted, Collection<String> alreadyAlerted) {
        if (alreadyPosted != null) posted.addAll(alreadyPosted);
        if (alreadyAlerted != null) alerted.addAll(alreadyAlerted);
        alerted.addAll(posted);
        trimAlerted();
    }

    /** New snapshot from the hub. Items keep the time this phone first saw them, so the delay is not affected by clock skew. */
    synchronized Plan update(List<Item> items, long now, int delaySec) { return update(items, now, delaySec, false); }
    /** 0.26.4: `hold` - the user is at the computer: new items wait (the hub answers again when that ends). */
    synchronized Plan update(List<Item> items, long now, int delaySec, boolean hold) {
        current = new ArrayList<>(items);
        return evaluate(now, delaySec, hold);
    }

    /** Re-check the last snapshot (delay timer or changed delay). */
    synchronized Plan evaluate(long now, int delaySec) { return evaluate(now, delaySec, false); }
    synchronized Plan evaluate(long now, int delaySec, boolean hold) {
        Plan plan = new Plan();
        Set<String> keys = new HashSet<>();
        long delay = Math.max(0, delaySec) * 1000L;
        for (Item item : current) {
            if (!keys.add(item.key)) continue;
            missingSince.remove(item.key);
            if (posted.contains(item.key)) continue;
            // an item that already alerted (it went away and came back) is shown again at once and silently
            if (alerted.contains(item.key)) { plan.post.add(item); plan.quiet.add(item.key); posted.add(item.key); continue; }
            long seen = firstSeen.computeIfAbsent(item.key, k -> now);
            long due = seen + delay;
            if (hold) continue;
            if (due <= now) { plan.post.add(item); posted.add(item.key); alerted.add(item.key); }
            else plan.nextCheckAt = earlier(plan.nextCheckAt, due);
        }
        firstSeen.keySet().retainAll(keys);
        for (Iterator<String> it = posted.iterator(); it.hasNext();) {
            String key = it.next();
            if (keys.contains(key)) continue;
            long gone = missingSince.computeIfAbsent(key, k -> now) + CANCEL_GRACE_MS;
            if (gone <= now) { plan.cancel.add(key); it.remove(); missingSince.remove(key); }
            else plan.nextCheckAt = earlier(plan.nextCheckAt, gone);
        }
        missingSince.keySet().retainAll(posted);
        trimAlerted();
        return plan;
    }

    private static long earlier(long a, long b) { return a < 0 || b < a ? b : a; }
    private void trimAlerted() {
        for (Iterator<String> it = alerted.iterator(); alerted.size() > ALERTED_LIMIT && it.hasNext();) { it.next(); it.remove(); }
    }
    /** Alerted keys, oldest first. */
    synchronized List<String> alerted() { return new ArrayList<>(alerted); }

    synchronized Set<String> posted() { return new HashSet<>(posted); }
}
