package org.longhall.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Channels and notifications. Private text is hidden on the lock screen behind a generic public version. */
final class DeviceNotifications {
    /** 0.25.3: "updates-2" replaces "updates" - same channel without the launcher badge (Android fixes badges at channel creation). */
    static final String NEEDS_YOU = "needs-you", UPDATES = "updates-2", CONNECTION = "connection";
    static final String EXTRA_OPEN_UPDATE = "org.longhall.app.OPEN_UPDATE";
    static final String EXTRA_MACHINE = "org.longhall.app.MACHINE", EXTRA_SESSION = "org.longhall.app.SESSION", EXTRA_KEY = "org.longhall.app.KEY";
    static final int CONNECTION_ID = 1;
    private static final String LEGACY_CHANNEL = "hub-updates", OLD_UPDATES = "updates";
    private static final Pattern SESSION_URL = Pattern.compile("#/s/([^/?#]{1,200})/([^/?#]{1,200})");

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("longhall-notifications", Context.MODE_PRIVATE); }
    static boolean permitted(Context c) { return Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED; }
    private static NotificationManager manager(Context c) { return c.getSystemService(NotificationManager.class); }

    static void ensureChannels(Context c) {
        NotificationManager m = manager(c);
        NotificationChannel needs = new NotificationChannel(NEEDS_YOU, "Needs you", NotificationManager.IMPORTANCE_HIGH);
        needs.setDescription("A session waits for your answer, approval or decision.");
        needs.enableVibration(true); needs.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        NotificationChannel updates = new NotificationChannel(UPDATES, "Updates", NotificationManager.IMPORTANCE_DEFAULT);
        updates.setDescription("Finished turns, reviews, failures and app updates.");
        updates.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        // only what waits for you counts on the app icon (0.25.3); finished turns and app updates do not
        updates.setShowBadge(false);
        NotificationChannel connection = new NotificationChannel(CONNECTION, "Connection", NotificationManager.IMPORTANCE_MIN);
        connection.setDescription("Shows while Longhall keeps the live connection to your hub.");
        connection.setSound(null, null); connection.enableVibration(false); connection.setShowBadge(false);
        m.createNotificationChannel(needs); m.createNotificationChannel(updates); m.createNotificationChannel(connection);
        m.deleteNotificationChannel(LEGACY_CHANNEL); m.deleteNotificationChannel(OLD_UPDATES);
    }

    /** 0.25.3: opening the app clears the informational notices (finished turns, reviews, failures, limits) from the shade. */
    static void clearNotices(Context c) {
        NotificationManager m = manager(c);
        for (android.service.notification.StatusBarNotification n : m.getActiveNotifications()) {
            String tag = n.getTag();
            if (tag != null && (tag.startsWith("notice:") || tag.startsWith("hub:"))) m.cancel(tag, n.getId());
        }
    }

    static boolean validId(String value) { return value != null && !value.isEmpty() && value.length() <= 200 && !value.contains("/") && value.chars().noneMatch(ch -> ch < 0x20 || ch == 0x7f); }
    static PendingIntent openIntent(Context c, String machine, String sessionId, int requestCode) {
        Intent intent = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (validId(machine) && validId(sessionId)) intent.putExtra(EXTRA_MACHINE, machine).putExtra(EXTRA_SESSION, sessionId).putExtra(EXTRA_KEY, HubLink.intentKey(c));
        return PendingIntent.getActivity(c, requestCode, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    /** 0.26.6: the update notice opens Settings at the Install button (extra read by LonghallDevicePlugin). */
    static PendingIntent updateIntent(Context c) {
        Intent intent = new Intent(c, MainActivity.class).putExtra(EXTRA_OPEN_UPDATE, true).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, "app-update".hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
    private static String clip(String text, int max) { if (text == null) return ""; text = text.trim(); return text.length() <= max ? text : text.substring(0, max - 1) + "…"; }

    static Notification connection(Context c, String text) {
        ensureChannels(c);
        Notification publicVersion = new NotificationCompat.Builder(c, CONNECTION).setSmallIcon(R.drawable.ic_notification).setContentTitle("Longhall").setContentText("Live connection").build();
        return new NotificationCompat.Builder(c, CONNECTION).setSmallIcon(R.drawable.ic_notification).setContentTitle("Longhall").setContentText(text)
            .setOngoing(true).setSilent(true).setShowWhen(false).setPriority(NotificationCompat.PRIORITY_MIN).setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(publicVersion)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openIntent(c, null, null, 0)).build();
    }

    private static String kindLabel(String kind) {
        switch (kind == null ? "" : kind) {
            case "permission": return "Permission request";
            case "question": return "Question";
            case "plan": return "Plan to review";
            case "dialog": return "Waiting in terminal";
            case "form": return "Form to answer";
            default: return "Needs you";
        }
    }
    /**
     * 0.25.5: title = the session, text = the decision as one question ("Allow Bash: npm test?"), and up to three answer
     * buttons the hub offers (Allow / Deny, the options of a question, Approve / Keep planning). Android mirrors the
     * buttons to a paired watch. An item without buttons opens the session.
     */
    static void postItem(Context c, AttentionTracker.Item item) { postItem(c, item, false); }
    /** `quiet`: the item rang before (it went away for a while and came back): show it again without any alert. */
    static void postItem(Context c, AttentionTracker.Item item, boolean quiet) {
        if (!permitted(c)) return;
        ensureChannels(c);
        Notification publicVersion = new NotificationCompat.Builder(c, NEEDS_YOU).setSmallIcon(R.drawable.ic_notification).setContentTitle("Longhall").setContentText("A Longhall session needs you").build();
        String title = clip(item.session.isEmpty() ? kindLabel(item.kind) : item.session, 80);
        String text = clip(item.text.isEmpty() ? item.title : item.text, 300);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, NEEDS_YOU).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title).setContentText(text).setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_REMINDER).setDefaults(NotificationCompat.DEFAULT_ALL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(publicVersion)
            .setContentIntent(openIntent(c, item.machine, item.sessionId, ("item:" + item.key).hashCode()))
            .setAutoCancel(true).setOnlyAlertOnce(true);
        if (quiet) b.setSilent(true).setPriority(NotificationCompat.PRIORITY_LOW);
        // with the app lock on, an answer from the lock screen needs the phone unlocked first
        boolean unlockFirst = !DeviceLock.NEVER.equals(c.getSharedPreferences("longhall-lock", Context.MODE_PRIVATE).getString("mode", DeviceLock.NEVER));
        for (int i = 0; i < Math.min(3, item.actions.length()); i++) {
            JSONObject a = item.actions.optJSONObject(i);
            if (a == null) continue;
            String label = clip(a.optString("label", ""), 40), path = a.optString("path", "");
            JSONObject body = a.optJSONObject("body");
            if (label.isEmpty() || body == null || !DevicePolicy.allowed("POST", path)) continue;
            Intent intent = new Intent(c, NotificationActionReceiver.class).setAction(NotificationActionReceiver.ACTION)
                .putExtra("key", item.key).putExtra("machine", item.machine).putExtra("sessionId", item.sessionId).putExtra("session", title)
                .putExtra("label", label).putExtra("path", path).putExtra("body", body.toString());
            PendingIntent pi = PendingIntent.getBroadcast(c, (item.key + "#" + i).hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            NotificationCompat.Action.Builder ab = new NotificationCompat.Action.Builder(0, label, pi);
            if (unlockFirst) ab.setAuthenticationRequired(true);
            b.addAction(ab.build());
        }
        manager(c).notify("item:" + item.key, 1, b.build());
    }
    /** After an answer from a notification button: the result in place of the question (an error keeps it tappable). */
    static void postActionResult(Context c, String key, String machine, String sessionId, String session, String text) {
        if (!permitted(c)) return;
        ensureChannels(c);
        manager(c).notify("item:" + key, 1, new NotificationCompat.Builder(c, NEEDS_YOU).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(session).setContentText(clip(text, 300)).setStyle(new NotificationCompat.BigTextStyle().bigText(clip(text, 300)))
            .setSilent(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(openIntent(c, machine, sessionId, ("item:" + key).hashCode())).setAutoCancel(true).build());
    }
    static void cancelItem(Context c, String key) { manager(c).cancel("item:" + key, 1); }

    private static String noticeTitle(String kind) {
        switch (kind == null ? "" : kind) {
            case "done": return "Turn finished";
            case "review": return "Ready for review";
            case "failure": return "Something failed";
            case "limit": return "Usage limit";
            case "proposal": return "New proposal";
            default: return "Longhall";
        }
    }
    /** Hub notice -> `updates`. Permission notices are skipped: the item itself alerts on `needs-you`. */
    static void postNotice(Context c, JSONObject notice) { postNotice(c, notice, false); }
    /** 0.26.4: `silent` - the user is at the computer: the notice is shown without sound or vibration. */
    static void postNotice(Context c, JSONObject notice, boolean silent) {
        if (!permitted(c) || "permission".equals(notice.optString("kind"))) return;
        // 0.25.5: "finished" alerts only when turned on in Settings, and short: the session name and "Finished"
        boolean done = "done".equals(notice.optString("kind"));
        if (done && !HubLink.doneNotices(c)) return;
        ensureChannels(c);
        long id = notice.optLong("id", -1); if (id < 0) return;
        String title = clip(notice.optString("title", ""), 200), body = clip(notice.optString("body", ""), 500);
        String machine = null, session = null;
        Matcher m = SESSION_URL.matcher(notice.optString("url", ""));
        if (m.matches()) { machine = m.group(1); session = m.group(2); }
        String text = title.isEmpty() ? body : body.isEmpty() ? title : title + ": " + body;
        if (text.isEmpty()) text = "Open Longhall to review an update.";
        String heading = noticeTitle(notice.optString("kind"));
        if (done) { heading = title.replaceFirst(":\\s*finished$", ""); text = "Finished"; }
        Notification publicVersion = new NotificationCompat.Builder(c, UPDATES).setSmallIcon(R.drawable.ic_notification).setContentTitle("Longhall").setContentText("Open Longhall to review an update.").build();
        manager(c).notify("notice:" + id, 1, new NotificationCompat.Builder(c, UPDATES).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(heading).setContentText(text).setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(publicVersion)
            .setContentIntent(openIntent(c, machine, session, ("notice:" + id).hashCode()))
            .setSilent(silent).setAutoCancel(true).setOnlyAlertOnce(true).build());
    }
    static void postUpdateAvailable(Context c, String version) {
        if (!permitted(c)) return;
        ensureChannels(c);
        manager(c).notify("app-update", 1, new NotificationCompat.Builder(c, UPDATES).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Longhall " + version + " is available").setContentText("Tap to open the update in Settings.")
            .setContentIntent(updateIntent(c)).setAutoCancel(true).setOnlyAlertOnce(true).build());
    }
    static void postInstallMessage(Context c, String title, String text, PendingIntent action) {
        if (!permitted(c)) return;
        ensureChannels(c);
        manager(c).notify("app-install", 1, new NotificationCompat.Builder(c, UPDATES).setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title).setContentText(text).setContentIntent(action != null ? action : openIntent(c, null, null, "app-install".hashCode()))
            .setAutoCancel(true).build());
    }

    /** Cancels needs-you alerts the link posted (link switched off). */
    static void cancelAlerts(Context c) {
        for (var n : manager(c).getActiveNotifications()) if (n.getTag() != null && n.getTag().startsWith("item:")) manager(c).cancel(n.getTag(), n.getId());
    }

    // Foreground alerts from the UI's own GET /api/notifications (compatibility with configureNotifications).
    static void configure(Context c, boolean enabled) {
        prefs(c).edit().putBoolean("enabled", enabled).apply();
        if (!enabled) for (var n : manager(c).getActiveNotifications()) if (n.getTag() != null && n.getTag().startsWith("hub:")) manager(c).cancel(n.getTag(), n.getId());
    }
    static void reset(Context c) { prefs(c).edit().clear().apply(); manager(c).cancelAll(); }
    static synchronized void publish(Context c, JSONObject response) throws Exception {
        if (!prefs(c).getBoolean("enabled", false) || !permitted(c) || HubLink.enabled(c)) return;
        JSONArray rows = response.optJSONArray("notifications"); if (rows == null) return;
        long previous = prefs(c).getLong("cursor", -1), highest = Math.max(0, previous);
        ensureChannels(c);
        Intent intent = new Intent(c, MainActivity.class).putExtra("openNotifications", true).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pending = PendingIntent.getActivity(c, "hub-notifications".hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i); long id = row.getLong("id"); highest = Math.max(highest, id);
            if (!NotificationCursor.isNew(id, previous)) continue;
            var publicNotice = new NotificationCompat.Builder(c, UPDATES).setSmallIcon(R.drawable.ic_notification).setContentTitle("Longhall").setContentText("Open Longhall to review an update.").build();
            manager(c).notify("hub:" + id, 1, new NotificationCompat.Builder(c, UPDATES).setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Longhall").setContentText(clip(row.optString("title", "Hub update"), 300))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setPublicVersion(publicNotice)
                .setContentIntent(pending).setAutoCancel(true).setOnlyAlertOnce(true).build());
        }
        prefs(c).edit().putLong("cursor", highest).apply();
    }
}
