package org.longhall.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.tls.HandshakeCertificates;
import okhttp3.tls.HeldCertificate;
import okio.Buffer;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import javax.net.ssl.HttpsURLConnection;
import java.io.File;
import java.security.MessageDigest;
import static org.junit.Assert.*;

/** Attention long-poll client and update download against an in-process TLS hub fixture. */
@RunWith(AndroidJUnit4.class)
public class HubLinkTest {
    private Context context;
    private NotificationManager manager;
    private MockWebServer server;
    private HubTransport.ConnectionFactory connections;
    private String origin;

    @Before public void setUp() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        context = instrumentation.getTargetContext();
        if (android.os.Build.VERSION.SDK_INT >= 33) instrumentation.getUiAutomation().grantRuntimePermission(context.getPackageName(), android.Manifest.permission.POST_NOTIFICATIONS);
        manager = context.getSystemService(NotificationManager.class);
        HubLink.reset(context);
        HeldCertificate cert = new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        var serverTls = new HandshakeCertificates.Builder().heldCertificate(cert).build();
        var trusted = new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        server = new MockWebServer();
        server.useHttps(serverTls.sslSocketFactory(), false); server.start();
        origin = "https://localhost:" + server.getPort();
        connections = url -> { var c = (HttpsURLConnection) url.openConnection(); c.setSSLSocketFactory(trusted.sslSocketFactory()); return c; };
    }
    @After public void tearDown() throws Exception { HubLink.reset(context); server.shutdown(); }

    private StatusBarNotification active(String tag) {
        for (var n : manager.getActiveNotifications()) if (tag.equals(n.getTag())) return n;
        return null;
    }
    /** NotificationManager posts and cancels asynchronously: wait briefly for the expected state. */
    private StatusBarNotification find(String tag) throws InterruptedException {
        for (int i = 0; i < 40 && active(tag) == null; i++) Thread.sleep(50);
        return active(tag);
    }
    private StatusBarNotification gone(String tag) throws InterruptedException {
        for (int i = 0; i < 40 && active(tag) != null; i++) Thread.sleep(50);
        return active(tag);
    }
    private static String item(String key, String title) {
        return "{\"key\":\"" + key + "\",\"kind\":\"permission\",\"machine\":\"mac\",\"sessionId\":\"f0801aea\",\"session\":\"LONGHALL\",\"tool\":\"claude\",\"title\":\"" + title + "\",\"since\":\"2026-12-02T18:00:00.000Z\"}";
    }

    @Test public void longPollPostsAndCancelsAlertsWithoutReplayingOldNotices() throws Exception {
        HubLink.store(context, true, 0);
        HubLink.setDoneNotices(context, true); // "turn finished" notices are off unless turned on in Settings
        JSONObject credential = new JSONObject().put("hubUrl", origin).put("token", "synthetic-link-token");
        LinkPoller poller = new LinkPoller(context);

        // First poll: baseline. Old notices are never replayed; the waiting item alerts (delay 0).
        server.enqueue(new MockResponse().setBody("{\"cursor\":512,\"state\":\"s1\",\"items\":[" + item("perm:mac:req-1", "Bash: npm test") + "],\"notices\":[{\"id\":500,\"kind\":\"done\",\"title\":\"Old\",\"body\":\"old\",\"url\":\"#/s/mac/x\"}],\"app\":null}"));
        assertEquals(LinkPoller.Status.OK, poller.poll(credential, connections, 1000).status);
        RecordedRequest first = server.takeRequest();
        // 0.26.23: with "Quiet while at the computer" at its default (60 s since 0.28.9, 30 s before) the link asks with quiet=60 (since 0.26.4)
        assertEquals("/api/devices/attention?quiet=60&wait=50", first.getPath());
        assertEquals("Bearer synthetic-link-token", first.getHeader("Authorization"));
        assertEquals("GET", first.getMethod());
        StatusBarNotification alert = find("item:perm:mac:req-1");
        assertNotNull(alert);
        assertEquals(DeviceNotifications.NEEDS_YOU, alert.getNotification().getChannelId());
        // the session is the alert's title, the request its text
        assertEquals("LONGHALL", alert.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE).toString());
        assertEquals("Bash: npm test", alert.getNotification().extras.getCharSequence(Notification.EXTRA_TEXT).toString());
        assertEquals(Notification.VISIBILITY_PRIVATE, alert.getNotification().visibility);
        assertEquals("A Longhall session needs you", alert.getNotification().publicVersion.extras.getCharSequence(Notification.EXTRA_TEXT).toString());
        assertNull(gone("notice:500"));
        assertEquals(512, HubLink.cursor(context));

        // Second poll: item answered (cancelled), a new notice arrives on `updates`.
        server.enqueue(new MockResponse().setBody("{\"cursor\":513,\"state\":\"s2\",\"items\":[],\"notices\":[{\"id\":513,\"kind\":\"done\",\"title\":\"LONGHALL\",\"body\":\"Turn finished\",\"url\":\"#/s/mac/f0801aea\"}],\"app\":null}"));
        assertEquals(LinkPoller.Status.OK, poller.poll(credential, connections, 2000).status);
        assertEquals("/api/devices/attention?after=512&quiet=60&state=s1&wait=50", server.takeRequest().getPath());
        // 0.25.6: an answered item's alert stays for the cancel grace (20 s), then the re-check removes it
        assertNotNull(find("item:perm:mac:req-1"));
        StatusBarNotification notice = find("notice:513");
        assertNotNull(notice);
        assertEquals(DeviceNotifications.UPDATES, notice.getNotification().getChannelId());
        assertEquals(513, HubLink.cursor(context));
        assertEquals(-1, poller.recheck(2000 + AttentionTracker.CANCEL_GRACE_MS));
        assertNull(gone("item:perm:mac:req-1"));
        assertTrue(HubLink.posted(context).isEmpty());

        // A delayed item waits for its delay, then the re-check posts it.
        HubLink.store(context, true, 30);
        server.enqueue(new MockResponse().setBody("{\"cursor\":513,\"state\":\"s3\",\"items\":[" + item("q:mac:2", "Pick a plan") + "],\"notices\":[]}"));
        LinkPoller.Outcome delayed = poller.poll(credential, connections, 30_000);
        server.takeRequest();
        assertEquals(60_000, delayed.nextCheckAt);
        assertNull(gone("item:q:mac:2"));
        assertEquals(-1, poller.recheck(60_000));
        assertNotNull(find("item:q:mac:2"));

        // Revoked device: 401 is reported so the service clears the credential and stops.
        server.enqueue(new MockResponse().setResponseCode(401).setBody("{\"error\":{\"code\":\"UNAUTHORIZED\"}}"));
        assertEquals(LinkPoller.Status.UNAUTHORIZED, poller.poll(credential, connections, 70_000).status);
        server.enqueue(new MockResponse().setResponseCode(404).setBody("{}"));
        assertEquals(LinkPoller.Status.ERROR, poller.poll(credential, connections, 70_000).status);
        assertEquals(5, server.getRequestCount());
    }

    @Test public void updateDownloadIsVerifiedAndOnlyFromThePairedOrigin() throws Exception {
        byte[] apk = "synthetic apk bytes".getBytes();
        String sha = HubTransport.hex(MessageDigest.getInstance("SHA-256").digest(apk));
        File out = new File(context.getCacheDir(), "download-test.apk");
        String url = origin + "/downloads/longhall.apk";

        server.enqueue(new MockResponse().setBody(new Buffer().write(apk)));
        HubTransport.download(origin, url, apk.length, sha, out, connections);
        assertEquals(apk.length, out.length());
        RecordedRequest request = server.takeRequest();
        assertEquals("/downloads/longhall.apk", request.getPath()); assertNull(request.getHeader("Authorization"));

        server.enqueue(new MockResponse().setBody(new Buffer().write(apk)));
        assertThrows(IllegalStateException.class, () -> HubTransport.download(origin, url, apk.length, "0".repeat(64), out, connections));
        assertFalse(out.exists());
        server.enqueue(new MockResponse().setBody(new Buffer().write(apk)));
        assertThrows(IllegalStateException.class, () -> HubTransport.download(origin, url, apk.length + 1, sha, out, connections));
        assertFalse(out.exists());
        server.enqueue(new MockResponse().setResponseCode(302).addHeader("Location", "https://other.example/longhall.apk"));
        assertThrows(IllegalStateException.class, () -> HubTransport.download(origin, url, apk.length, sha, out, connections));
        assertEquals(4, server.getRequestCount());
        // Another origin is refused before any request.
        assertThrows(IllegalArgumentException.class, () -> HubTransport.download(origin, "https://other.example/downloads/longhall.apk", apk.length, sha, out, connections));
        assertEquals(4, server.getRequestCount());
        for (int i = 0; i < 3; i++) assertEquals("/downloads/longhall.apk", server.takeRequest().getPath());

        server.enqueue(new MockResponse().setBody("{\"apkUrl\":\"" + url + "\",\"version\":\"999.0.0\",\"versionCode\":999000000,\"sha256\":\"" + sha + "\",\"size\":" + apk.length + "}"));
        AppUpdater.Offer offer = AppUpdater.fetch(origin, connections);
        assertEquals("/api/mobile/install", server.takeRequest().getPath());
        assertEquals(999000000, offer.versionCode); assertEquals(apk.length, offer.size);
        server.enqueue(new MockResponse().setBody("{\"apkUrl\":null,\"version\":null,\"versionCode\":null,\"sha256\":null,\"size\":null}"));
        assertNull(AppUpdater.fetch(origin, connections));
        // A file that is not a Longhall APK is rejected after download.
        server.enqueue(new MockResponse().setBody(new Buffer().write(apk)));
        assertThrows(IllegalStateException.class, () -> AppUpdater.download(context, origin, offer, connections));
    }
}
