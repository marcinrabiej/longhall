package org.longhall.app;
import org.junit.Test;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import static org.junit.Assert.*;

public class LinkLogicTest {
    private static AttentionTracker.Item item(String key) { return new AttentionTracker.Item(key, "permission", "mac", "s1", "LONGHALL", "claude", "Bash: npm test"); }

    @Test public void itemsAlertAfterTheirDelayOnceAndCancelWhenGone() {
        AttentionTracker t = new AttentionTracker(Collections.emptySet());
        AttentionTracker.Plan p = t.update(Arrays.asList(item("a")), 1000, 30);
        assertTrue(p.post.isEmpty()); assertEquals(31000, p.nextCheckAt);
        p = t.evaluate(30999, 30); assertTrue(p.post.isEmpty()); assertEquals(31000, p.nextCheckAt);
        p = t.update(Arrays.asList(item("a"), item("b")), 20000, 30); // a keeps its first-seen time
        assertTrue(p.post.isEmpty()); assertEquals(31000, p.nextCheckAt);
        p = t.evaluate(31000, 30); assertEquals(1, p.post.size()); assertEquals("a", p.post.get(0).key); assertEquals(50000, p.nextCheckAt);
        p = t.update(Arrays.asList(item("a"), item("b")), 40000, 30); assertTrue(p.post.isEmpty()); // no repeat
        p = t.update(Arrays.asList(item("b")), 45000, 30); assertTrue(p.cancel.isEmpty()); assertEquals(50000, p.nextCheckAt); // a: grace until 65000
        p = t.update(Collections.emptyList(), 46000, 30); assertTrue(p.cancel.isEmpty()); assertEquals(65000, p.nextCheckAt); // b never alerted: nothing to cancel
        p = t.evaluate(65000, 30); assertEquals(Arrays.asList("a"), p.cancel); assertEquals(-1, p.nextCheckAt);
        p = t.update(Arrays.asList(item("b")), 67000, 30); assertEquals(97000, p.nextCheckAt); // came back: new wait
    }
    @Test public void atTheComputerDecisionsWaitAndAlertWhenTheUserLeaves() {
        AttentionTracker t = new AttentionTracker(Collections.emptySet());
        AttentionTracker.Plan p = t.update(Arrays.asList(item("a")), 0, 30, true);
        assertTrue(p.post.isEmpty()); assertEquals(-1, p.nextCheckAt); // the hub answers again when the quiet time ends
        p = t.update(Arrays.asList(item("a")), 60000, 30, true); assertTrue(p.post.isEmpty()); // still at the computer
        p = t.update(Arrays.asList(item("a")), 70000, 30, false); assertEquals(1, p.post.size()); // left: alerts at once (seen 70 s ago)
        AttentionTracker u = new AttentionTracker(Collections.emptySet());
        u.update(Arrays.asList(item("b")), 0, 30, true);
        p = u.update(Collections.emptyList(), 10000, 30, true); assertTrue(p.post.isEmpty() && p.cancel.isEmpty()); // answered at the desk: never rang
        assertTrue(LinkPoller.path(5, "abc", 30).contains("quiet=30&"));
        // 0.26.23: every path the link builds must pass the app's own request policy (with quiet it did not)
        for (String path : new String[]{LinkPoller.path(5, "abc", 30), LinkPoller.path(5, "abc", 0), LinkPoller.path(-1, null, 3600), LinkPoller.path(0, "s-1_x", 60, 0), LinkPoller.path(512, null, 0, 0)}) assertTrue(path, DevicePolicy.backgroundAllowed("GET", path));
        assertFalse(DevicePolicy.backgroundAllowed("GET", "/api/devices/attention?after=5&quiet=30&x=1&wait=50"));
        assertFalse(DevicePolicy.backgroundAllowed("GET", "/api/devices/attention?after=5&quiet=99999&wait=50"));
        assertTrue(!LinkPoller.path(5, "abc", 0).contains("quiet="));
        assertTrue(LinkPoller.path(5, "abc", 0, 0).endsWith("wait=0"));
        assertTrue(LinkPoller.path(5, "abc", 0).endsWith("wait=" + LinkPoller.WAIT_SEC));
    }
    @Test public void aMomentaryGapNeitherCancelsNorRingsAgain() {
        AttentionTracker t = new AttentionTracker(Collections.emptySet());
        AttentionTracker.Plan p = t.update(Arrays.asList(item("a")), 0, 0);
        assertEquals(1, p.post.size()); assertTrue(p.quiet.isEmpty());
        p = t.update(Collections.emptyList(), 1000, 0); // the machine reconnects: its items vanish for a moment
        assertTrue(p.cancel.isEmpty()); assertEquals(21000, p.nextCheckAt);
        p = t.update(Arrays.asList(item("a")), 5000, 0);
        assertTrue(p.post.isEmpty()); assertTrue(p.cancel.isEmpty()); assertEquals(-1, p.nextCheckAt);
        assertEquals(-1, t.evaluate(30000, 0).nextCheckAt); // the old grace timer does not cancel it
    }
    @Test public void anItemThatComesBackLaterIsShownSilently() {
        AttentionTracker t = new AttentionTracker(Collections.emptySet());
        t.update(Arrays.asList(item("a")), 0, 30);
        assertEquals(1, t.evaluate(30000, 30).post.size());
        t.update(Collections.emptyList(), 40000, 30);
        assertEquals(Arrays.asList("a"), t.evaluate(60000, 30).cancel);
        AttentionTracker.Plan p = t.update(Arrays.asList(item("a")), 120000, 30); // back after two minutes: at once, no alert
        assertEquals(1, p.post.size()); assertTrue(p.quiet.contains("a"));
        // and after a restart of the service, from the saved list
        AttentionTracker restarted = new AttentionTracker(Collections.emptySet(), t.alerted());
        p = restarted.update(Arrays.asList(item("a"), item("b")), 0, 0);
        assertEquals(2, p.post.size()); assertTrue(p.quiet.contains("a")); assertFalse(p.quiet.contains("b"));
    }
    @Test public void alertedKeysAreCapped() {
        java.util.List<String> many = new java.util.ArrayList<>();
        for (int i = 0; i < AttentionTracker.ALERTED_LIMIT + 50; i++) many.add("k" + i);
        AttentionTracker t = new AttentionTracker(Collections.emptySet(), many);
        assertEquals(AttentionTracker.ALERTED_LIMIT, t.alerted().size());
        assertEquals("k50", t.alerted().get(0));
    }
    @Test public void zeroDelayAlertsImmediatelyAndDuplicatesCollapse() {
        AttentionTracker t = new AttentionTracker(Collections.emptySet());
        AttentionTracker.Plan p = t.update(Arrays.asList(item("a"), item("a")), 5, 0);
        assertEquals(1, p.post.size()); assertEquals(-1, p.nextCheckAt);
        assertTrue(t.posted().contains("a"));
    }
    @Test public void postedKeysSurviveRestartAndAreCancelledWhenGone() {
        AttentionTracker t = new AttentionTracker(Arrays.asList("old", "kept"));
        AttentionTracker.Plan p = t.update(Arrays.asList(item("kept")), 0, 30);
        assertTrue(p.cancel.isEmpty()); assertTrue(p.post.isEmpty()); assertEquals(AttentionTracker.CANCEL_GRACE_MS, p.nextCheckAt);
        p = t.evaluate(AttentionTracker.CANCEL_GRACE_MS, 30);
        assertEquals(Arrays.asList("old"), p.cancel); assertEquals(-1, p.nextCheckAt);
    }
    @Test public void shorterDelayTakesEffectOnRecheck() {
        AttentionTracker t = new AttentionTracker(Collections.emptySet());
        t.update(Arrays.asList(item("a")), 0, 120);
        assertEquals(1, t.evaluate(31000, 30).post.size());
    }
    @Test public void backoffDoublesFromTwoSecondsToSixty() {
        Backoff b = new Backoff();
        long[] expected = {2000, 4000, 8000, 16000, 30000, 30000, 30000};
        for (long e : expected) assertEquals(e, b.next());
        b.reset(); assertEquals(2000, b.next());
    }
    @Test public void versionCodeMatchesGradleFormula() {
        assertEquals(25000, VersionCode.of("0.25.0"));
        assertEquals(1002003, VersionCode.of("1.2.3"));
        for (String v : new String[]{"0.25", "0.25.0-beta", "v0.25.0", "", "1.2.3.4", "3000.0.0"}) assertThrows(v, IllegalArgumentException.class, () -> VersionCode.of(v));
        assertFalse(VersionCode.valid(null));
        assertTrue(VersionCode.isNewer(25001, 25000)); assertFalse(VersionCode.isNewer(25000, 25000)); assertFalse(VersionCode.isNewer(0, -1));
    }
    @Test public void updatesComeOnlyFromThePairedOrigin() {
        assertEquals("/downloads/longhall.apk", UpdatePolicy.apkPath("https://hub.tail1.ts.net", "https://hub.tail1.ts.net/downloads/longhall.apk"));
        assertEquals("/downloads/longhall.apk", UpdatePolicy.apkPath("https://HUB.tail1.ts.net", "https://hub.tail1.ts.net:443/downloads/longhall.apk"));
        assertEquals("/downloads/longhall.apk", UpdatePolicy.apkPath("https://hub.example.com:8443", "https://hub.example.com:8443/downloads/longhall.apk"));
        List<String> bad = Arrays.asList("https://evil.example/downloads/longhall.apk", "http://hub.tail1.ts.net/downloads/longhall.apk", "https://hub.tail1.ts.net:8443/downloads/longhall.apk",
            "https://u@hub.tail1.ts.net/downloads/longhall.apk", "https://hub.tail1.ts.net/downloads/longhall.apk?x=1", "https://hub.tail1.ts.net/downloads/../api/tree.apk",
            "https://hub.tail1.ts.net/api/tree", "https://hub.tail1.ts.net/downloads/longhall.apk#x", "//hub.tail1.ts.net/downloads/longhall.apk", "");
        for (String url : bad) assertThrows(url, IllegalArgumentException.class, () -> UpdatePolicy.apkPath("https://hub.tail1.ts.net", url));
        UpdatePolicy.checkSize(1); UpdatePolicy.checkSize(UpdatePolicy.MAX_APK_BYTES);
        assertThrows(IllegalArgumentException.class, () -> UpdatePolicy.checkSize(0));
        assertThrows(IllegalArgumentException.class, () -> UpdatePolicy.checkSize(UpdatePolicy.MAX_APK_BYTES + 1));
        UpdatePolicy.checkSha256("a".repeat(64));
        assertThrows(IllegalArgumentException.class, () -> UpdatePolicy.checkSha256("a".repeat(63)));
        assertThrows(IllegalArgumentException.class, () -> UpdatePolicy.checkSha256(null));
    }
    @Test public void attentionItemsParseSafely() throws Exception {
        var rows = new org.json.JSONArray("[{\"key\":\"perm:mac:req-1\",\"kind\":\"permission\",\"machine\":\"mac\",\"sessionId\":\"s1\",\"session\":\"LONGHALL\",\"tool\":\"claude\",\"title\":\"Bash: npm test\"},{\"kind\":\"question\"},5]");
        var items = LinkPoller.items(rows);
        assertEquals(1, items.size()); assertEquals("perm:mac:req-1", items.get(0).key); assertEquals("LONGHALL", items.get(0).session);
        assertTrue(LinkPoller.items(null).isEmpty());
        assertEquals("", items.get(0).text); assertEquals(0, items.get(0).actions.length());
    }
    @Test public void attentionItemsCarryQuestionAndAnswers() throws Exception {
        var rows = new org.json.JSONArray("[{\"key\":\"perm:mac:r1\",\"kind\":\"permission\",\"machine\":\"mac\",\"sessionId\":\"s1\",\"session\":\"LONGHALL\",\"title\":\"Bash: npm test\",\"text\":\"Allow Bash: npm test?\",\"actions\":[{\"label\":\"Allow\",\"path\":\"/api/machines/mac/permissions/r1/respond\",\"body\":{\"decision\":\"allow\",\"confirm\":true}}]}]");
        var item = LinkPoller.items(rows).get(0);
        assertEquals("Allow Bash: npm test?", item.text);
        assertEquals("Allow", item.actions.getJSONObject(0).getString("label"));
        // the answer paths the hub offers are inside the device policy
        assertTrue(DevicePolicy.allowed("POST", item.actions.getJSONObject(0).getString("path")));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/s1/agy-decision"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/s1/dialog"));
    }

    @org.junit.Test public void keyboardImagesOnlyOfConcreteImageTypes() {
        assertTrue(LonghallWebView.pageType("image/png"));
        assertTrue(LonghallWebView.pageType("image/jpeg"));
        assertTrue(!LonghallWebView.pageType("image/*"));
        assertTrue(!LonghallWebView.pageType("image/svg+xml"));
        assertTrue(!LonghallWebView.pageType("text/html"));
        assertTrue(!LonghallWebView.pageType(null));
    }

    @org.junit.Test public void watchdogReplacesADeadOrStuckWorker() {
        long now = 1_000_000;
        org.junit.Assert.assertTrue("dead thread", LinkWatchdog.stuck(false, now, -1, now));
        org.junit.Assert.assertFalse("a long-poll within its read timeout", LinkWatchdog.stuck(true, now, now - LinkPoller.READ_TIMEOUT_MS, now));
        org.junit.Assert.assertTrue("a request past its read timeout and margin", LinkWatchdog.stuck(true, now, now - LinkWatchdog.POLL_LIMIT_MS - 1, now - 200_000));
        org.junit.Assert.assertFalse("a backoff pause", LinkWatchdog.stuck(true, now, -1, now - Backoff.MAX_MS));
        org.junit.Assert.assertTrue("no request and no pause for too long", LinkWatchdog.stuck(true, now, -1, now - LinkWatchdog.IDLE_LIMIT_MS - 1));
    }
}
