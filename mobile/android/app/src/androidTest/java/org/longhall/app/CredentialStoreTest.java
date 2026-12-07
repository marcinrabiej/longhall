package org.longhall.app;
import android.content.Context;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class CredentialStoreTest {
    @Test public void keystoreEncryptsPersistsAndDetectsTampering() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String name = "credential-instrumentation", alias = "longhall-test-key";
        CredentialStore store = new CredentialStore(context, name, alias);
        try {
            store.clear(); assertFalse(store.hasCredential());
            store.save(new JSONObject().put("token", "synthetic-secret-token").put("hubUrl", "https://hub.example.com"));
            String disk = context.getSharedPreferences(name, Context.MODE_PRIVATE).getAll().toString();
            assertFalse(disk.contains("synthetic-secret-token")); assertFalse(disk.contains("hub.example.com"));
            assertEquals("synthetic-secret-token", new CredentialStore(context, name, alias).read().getString("token"));
            var old = store.read();
            store.save(new JSONObject().put("token", "replacement-token").put("hubUrl", "https://hub.example.com"));
            assertFalse(new CredentialStore(context, name, alias).clearIfCurrent(old));
            assertEquals("replacement-token", store.read().getString("token"));
            context.getSharedPreferences(name, Context.MODE_PRIVATE).edit().putString("ciphertext", "AAAA").commit();
            assertThrows(IllegalStateException.class, store::read); assertFalse(store.hasCredential());
        } finally { store.clear(); }
    }
    @Test public void liveLinkIsOptInBaselinesAndIsClearedOnDisconnect() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        HubLink.reset(context); assertFalse(HubLink.enabled(context)); assertEquals(30, HubLink.delaySec(context));
        HubLink.store(context, true, 120); assertTrue(HubLink.enabled(context)); assertEquals(120, HubLink.delaySec(context)); assertEquals(-1, HubLink.cursor(context));
        HubLink.saveCursor(context, 77);
        HubLink.store(context, true, 0); assertEquals(77, HubLink.cursor(context)); assertEquals(0, HubLink.delaySec(context)); // delay change keeps the cursor
        HubLink.store(context, false, null); HubLink.store(context, true, null); assertEquals(-1, HubLink.cursor(context)); // re-enable: new baseline
        HubLink.reset(context); assertFalse(HubLink.enabled(context)); assertEquals(-1, HubLink.cursor(context));
        String key = HubLink.intentKey(context); assertTrue(key.matches("[0-9a-f]{32}")); assertEquals(key, HubLink.intentKey(context));
    }
    @Test public void notificationsBaselineDeduplicateAndHidePrivateContent() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        Context context = instrumentation.getTargetContext();
        if (android.os.Build.VERSION.SDK_INT >= 33) instrumentation.getUiAutomation().grantRuntimePermission(context.getPackageName(), android.Manifest.permission.POST_NOTIFICATIONS);
        var manager = context.getSystemService(android.app.NotificationManager.class);
        try {
            HubLink.reset(context); DeviceNotifications.configure(context, true);
            DeviceNotifications.publish(context, new JSONObject("{\"notifications\":[{\"id\":1,\"title\":\"Previous update\"}]}"));
            assertEquals(0, manager.getActiveNotifications().length);
            var update = new JSONObject("{\"notifications\":[{\"id\":2,\"title\":\"Private update\"}]}" );
            DeviceNotifications.publish(context, update); DeviceNotifications.publish(context, update);
            var notices = manager.getActiveNotifications(); assertEquals(1, notices.length);
            assertEquals(android.app.Notification.VISIBILITY_PRIVATE, notices[0].getNotification().visibility);
            assertEquals("Open Longhall to review an update.", notices[0].getNotification().publicVersion.extras.getString(android.app.Notification.EXTRA_TEXT));
        } finally { HubLink.reset(context); }
    }
}
