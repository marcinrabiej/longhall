package org.longhall.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

/**
 * 0.25.5: an answer button on a needs-you notification (also from a paired watch). Sends the hub-offered answer over the
 * paired credential; only paths the device policy allows, only bodies with confirm: true. Not exported: only this
 * app's own PendingIntents reach it.
 */
public class NotificationActionReceiver extends BroadcastReceiver {
    static final String ACTION = "org.longhall.app.NOTIFICATION_ANSWER";

    @Override public void onReceive(Context context, Intent intent) {
        if (!ACTION.equals(intent.getAction())) return;
        final Context c = context.getApplicationContext();
        final String key = intent.getStringExtra("key"), machine = intent.getStringExtra("machine"), sessionId = intent.getStringExtra("sessionId");
        final String session = intent.getStringExtra("session"), label = intent.getStringExtra("label"), path = intent.getStringExtra("path"), raw = intent.getStringExtra("body");
        if (key == null || path == null || raw == null) return;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            String title = session == null || session.isEmpty() ? "Longhall" : session;
            try {
                JSONObject body = new JSONObject(raw);
                if (!DevicePolicy.allowed("POST", path) || !body.optBoolean("confirm", false)) throw new IllegalArgumentException("This answer cannot be sent from a notification.");
                CredentialStore store = new CredentialStore(c);
                if (!store.hasCredential()) throw new IllegalStateException("Longhall is not paired.");
                JSONObject credential = store.read();
                DeviceNotifications.postActionResult(c, key, machine, sessionId, title, "Sending: " + label + "…");
                HubTransport.Reply reply = HubTransport.call(credential.getString("hubUrl"), path, "POST", body, credential.getString("token"));
                if (reply.status >= 200 && reply.status < 300) {
                    // Antigravity may keep its dialog open after the answer: say so instead of clearing it
                    if (reply.body != null && reply.body.has("closed") && !reply.body.optBoolean("closed", true)) DeviceNotifications.postActionResult(c, key, machine, sessionId, title, "Sent, but Antigravity still shows the dialog - answer it on the computer.");
                    else DeviceNotifications.cancelItem(c, key);
                } else {
                    String message = reply.body != null ? reply.body.optString("message", reply.body.optString("error", "")) : "";
                    DeviceNotifications.postActionResult(c, key, machine, sessionId, title, "Not sent (" + reply.status + (message.isEmpty() ? "" : ": " + message) + "). Tap to open the session.");
                }
            } catch (Exception e) {
                DeviceNotifications.postActionResult(c, key, machine, sessionId, title, "Not sent: " + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()) + ". Tap to open the session.");
            } finally { pending.finish(); }
        }, "longhall-notification-answer").start();
    }
}
