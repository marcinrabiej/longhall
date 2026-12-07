package org.longhall.app;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

/** One read-only attention long-poll and its effect on notifications. Used by HubLinkService; never sends anything. */
final class LinkPoller {
    static final int WAIT_SEC = 50;
    static final int READ_TIMEOUT_MS = 65000;
    enum Status { OK, UNAUTHORIZED, ERROR }
    static final class Outcome {
        final Status status; final String error; final long nextCheckAt;
        Outcome(Status status, String error, long nextCheckAt) { this.status = status; this.error = error; this.nextCheckAt = nextCheckAt; }
    }
    private final Context context;
    private final AttentionTracker tracker;
    private String state;
    /** 0.26.4: the last reply said the user is at the computer */
    private boolean hold;

    LinkPoller(Context context) {
        this.context = context.getApplicationContext();
        tracker = new AttentionTracker(HubLink.posted(this.context), HubLink.alerted(this.context));
    }

    static String path(long after, String state) { return path(after, state, 0); }
    /** 0.26.4: `quietSec` > 0 asks the hub whether the web panel was used in the last quietSec seconds (desk.quiet). */
    static String path(long after, String state, int quietSec) { return path(after, state, quietSec, WAIT_SEC); }
    /** 0.26.9: `waitSec` 0 asks for an answer at once (the first poll after a lost connection, so "Reconnecting…" clears). */
    static String path(long after, String state, int quietSec, int waitSec) {
        StringBuilder path = new StringBuilder("/api/devices/attention?");
        if (after >= 0) path.append("after=").append(after).append('&');
        if (quietSec > 0) path.append("quiet=").append(quietSec).append('&');
        if (state != null && state.matches("[A-Za-z0-9_-]{1,64}")) path.append("state=").append(state).append('&');
        return path.append("wait=").append(Math.max(0, waitSec)).toString();
    }

    /** `now` is monotonic time (SystemClock.elapsedRealtime). */
    Outcome poll(JSONObject credential, HubTransport.ConnectionFactory connections, long now) throws Exception { return poll(credential, connections, now, WAIT_SEC); }
    Outcome poll(JSONObject credential, HubTransport.ConnectionFactory connections, long now, int waitSec) throws Exception {
        long previous = HubLink.cursor(context);
        HubTransport.Reply reply = HubTransport.call(credential.getString("hubUrl"), path(previous, state, HubLink.deskQuietSec(context), waitSec), "GET", null, credential.getString("token"), READ_TIMEOUT_MS, connections);
        if (reply.status == 401) return new Outcome(Status.UNAUTHORIZED, null, -1);
        if (reply.status == 404) return new Outcome(Status.ERROR, "This hub does not offer live alerts yet. Update Longhall on the hub.", -1);
        if (reply.status != 200) return new Outcome(Status.ERROR, "The hub answered with HTTP " + reply.status + ".", -1);
        return new Outcome(Status.OK, null, apply(reply.body, now));
    }

    /** Applies one attention reply; returns the monotonic time of the next delayed alert or -1. */
    long apply(JSONObject body, long now) {
        long previous = HubLink.cursor(context);
        // 0.26.4: the user is at the computer (web panel input in the last N seconds): decisions wait, notices are silent
        JSONObject desk = body.optJSONObject("desk");
        hold = desk != null && desk.optBoolean("quiet", false);
        JSONArray notices = body.optJSONArray("notices");
        if (notices != null && previous >= 0) {
            for (int i = 0; i < notices.length(); i++) {
                JSONObject notice = notices.optJSONObject(i);
                if (notice != null && NotificationCursor.isNew(notice.optLong("id", -1), previous)) DeviceNotifications.postNotice(context, notice, hold);
            }
        }
        HubLink.saveCursor(context, NotificationCursor.next(previous, body.optLong("cursor", -1)));
        String next = body.optString("state", "");
        state = next.isEmpty() ? null : next;
        AttentionTracker.Plan plan = tracker.update(items(body.optJSONArray("items")), now, HubLink.delaySec(context), hold);
        applyPlan(plan);
        JSONObject app = body.optJSONObject("app");
        if (app != null) AppUpdater.notifyIfNewer(context, app.optString("version", ""), app.optLong("versionCode", 0));
        return plan.nextCheckAt;
    }

    /** Delay timer or changed delay: re-evaluates the last snapshot without a request. */
    long recheck(long now) {
        AttentionTracker.Plan plan = tracker.evaluate(now, HubLink.delaySec(context), hold);
        applyPlan(plan);
        return plan.nextCheckAt;
    }

    private void applyPlan(AttentionTracker.Plan plan) {
        for (AttentionTracker.Item item : plan.post) DeviceNotifications.postItem(context, item, plan.quiet.contains(item.key));
        for (String key : plan.cancel) DeviceNotifications.cancelItem(context, key);
        if (plan.changed()) { HubLink.savePosted(context, tracker.posted()); HubLink.saveAlerted(context, tracker.alerted()); }
    }

    static List<AttentionTracker.Item> items(JSONArray rows) {
        List<AttentionTracker.Item> out = new ArrayList<>();
        if (rows == null) return out;
        for (int i = 0; i < rows.length() && out.size() < 100; i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            String key = row.optString("key", "");
            if (key.isEmpty() || key.length() > 300 || key.indexOf('\n') >= 0) continue;
            out.add(new AttentionTracker.Item(key, row.optString("kind", ""), row.optString("machine", ""), row.optString("sessionId", ""),
                row.optString("session", ""), row.optString("tool", ""), row.optString("title", ""), row.optString("text", ""), row.optJSONArray("actions")));
        }
        return out;
    }
}
