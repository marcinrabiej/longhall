package org.longhall.app;
import org.junit.Test;
import static org.junit.Assert.*;
public class DevicePolicyTest {
    @Test public void onlyHttpsOriginsWithoutEmbeddedSecrets() {
        assertEquals("https://hub.example.com:8443", DevicePolicy.origin("https://hub.example.com:8443/"));
        for (String input : new String[]{"http://hub.example.com", "https://u:p@hub.example.com", "https://hub.example.com/path", "https://hub.example.com?token=x", "https://hub.example.com#fragment", "file:///tmp/hub", "https://hub.example.com:0"}) {
            assertThrows(IllegalArgumentException.class, () -> DevicePolicy.origin(input));
        }
    }
    @Test public void bridgeCannotCallAdminRoutesOrAlternateOrigins() {
        assertTrue(DevicePolicy.allowed("GET", "/api/notifications"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/inbox"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/f0801aea-1/restart"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/f0801aea-1/clear"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/f0801aea-1/kill"));
        assertFalse(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/f0801aea-1/set"));
        assertTrue(DevicePolicy.allowed("GET", "/api/limits/all")); assertFalse(DevicePolicy.allowed("GET", "/api/limits/all?refresh=1"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/usage")); assertFalse(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/usage?x=1"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/1bc82cb7-3/image?upload=2026-12-05T11-14-38-337Z-1bc82cb7-ccd82f.jpg&json=1"));
        assertFalse(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/1bc82cb7-3/image?line=3&n=0"));
        assertFalse(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/1bc82cb7-3/image?upload=a.jpg"));
        assertTrue(DevicePolicy.allowed("POST", "/api/inbox/42/cancel"));
        assertFalse(DevicePolicy.allowed("POST", "/api/inbox/x/cancel"));
        assertFalse(DevicePolicy.allowed("GET", "/api/inbox/42/cancel"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/node/sessions/session/send"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/node/sessions/session/history?limit=80"));
        assertTrue(DevicePolicy.allowed("GET", "/api/settings/display"));
        assertTrue(DevicePolicy.allowed("GET", "/api/mobile/install"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/history?limit=400"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/history?limit=1&beforeLine=1234"));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/history"));
        // 0.26.23: new entries only, and a session list request the hub holds until something changes
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/history?limit=400&afterLine=1234"));
        assertTrue(DevicePolicy.allowed("GET", "/api/tree?version=0a1b2c3d4e5f-6a7b8c9d0e1f&wait=15"));
        assertTrue(DevicePolicy.heldRead("GET", "/api/tree?version=0a1b2c3d4e5f-6a7b8c9d0e1f&wait=15"));
        assertFalse(DevicePolicy.heldRead("GET", "/api/tree"));
        assertFalse(DevicePolicy.heldRead("POST", "/api/tree?version=0a1b2c3d4e5f-6a7b8c9d0e1f&wait=15"));
        for (String path : new String[]{"/api/tree?wait=15", "/api/tree?version=0a1b2c-0a1b2c&wait=20", "/api/tree?version=0a1b2c-0a1b2c&wait=0", "/api/tree?version=XYZ-0a1b2c&wait=5", "/api/tree?version=0a1b2c-0a1b2c&wait=5&x=1",
            "/api/machines/mac/sessions/s/history?limit=10&afterLine=x", "/api/machines/mac/sessions/s/history?limit=10&afterLine=1&beforeLine=9", "/api/machines/mac/sessions/s/history?afterLine=3"}) assertFalse(path, DevicePolicy.allowed("GET", path));
        assertTrue(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/dialog"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/f0801aea-1/agy-decision"));
        assertTrue(DevicePolicy.allowed("POST", "/api/seen"));
        assertTrue(DevicePolicy.allowed("POST", "/api/machines/mac/sessions/abc/upload"));
        assertTrue(DevicePolicy.allowed("GET", "/api/pins")); assertTrue(DevicePolicy.allowed("GET", "/api/settings/coordinator"));
        assertFalse(DevicePolicy.allowed("POST", "/api/pins")); assertFalse(DevicePolicy.allowed("POST", "/api/settings/coordinator"));
        assertFalse(DevicePolicy.allowed("GET", "/api/machines/mac/sessions/f0801aea-1/agy-decision"));
        for (String path : new String[]{"/api/machines/mac/sessions/s/history?limit=401", "/api/machines/mac/sessions/s/history?limit=0", "/api/machines/mac/sessions/s/history?beforeLine=3",
            "/api/machines/mac/sessions/s/history?limit=10&beforeLine=x", "/api/machines/mac/sessions/s/history?limit=10&other=1", "/api/devices/attention?wait=50", "/api/devices/attention", "/api/devices/pairing", "/api/mobile/install?x=1"}) assertFalse(path, DevicePolicy.allowed("GET", path));
        for (String path : new String[]{"https://other.example/api/tree", "//other.example/api/tree", "/api/devices/pairing", "/api/armory/deploy", "/api/machines/node/rpc", "/api/machines/node/sessions/session/set", "/api/../tree"}) assertFalse(path, DevicePolicy.allowed("POST", path));
    }
    @Test public void attentionIsReadOnlyAndServiceOnly() {
        assertTrue(DevicePolicy.backgroundAllowed("GET", "/api/devices/attention?wait=50"));
        assertTrue(DevicePolicy.backgroundAllowed("GET", "/api/devices/attention?after=512&state=9f2c1a0b&wait=50"));
        assertTrue(DevicePolicy.backgroundAllowed("GET", "/api/devices/attention?after=0&wait=50"));
        for (String path : new String[]{"/api/devices/attention?wait=50&x=1", "/api/devices/attention?state=a.b&wait=50", "/api/devices/attention?after=-1&wait=50", "/api/devices/attention?wait=500", "/api/tree", "/api/../devices/attention?wait=50"})
            assertFalse(path, DevicePolicy.backgroundAllowed("GET", path));
        assertFalse(DevicePolicy.backgroundAllowed("POST", "/api/devices/attention?wait=50"));
        assertEquals("/api/devices/attention?wait=50", LinkPoller.path(-1, null));
        assertEquals("/api/devices/attention?after=512&state=9f2c1a0b&wait=50", LinkPoller.path(512, "9f2c1a0b"));
        assertEquals("/api/devices/attention?after=3&wait=50", LinkPoller.path(3, "bad/state"));
        assertTrue(DevicePolicy.backgroundAllowed("GET", LinkPoller.path(512, "9f2c1a0b")));
    }
    @Test public void backgroundCursorDoesNotReplayHistory() {
        assertFalse(NotificationCursor.isNew(8, -1)); assertFalse(NotificationCursor.isNew(8, 8)); assertFalse(NotificationCursor.isNew(7, 8)); assertTrue(NotificationCursor.isNew(9, 8));
        assertEquals(512, NotificationCursor.next(-1, 512)); // first poll: baseline
        assertEquals(520, NotificationCursor.next(512, 520));
        assertEquals(512, NotificationCursor.next(512, 512));
        assertEquals(4, NotificationCursor.next(512, 4)); // hub log restarted: re-baseline
        assertEquals(512, NotificationCursor.next(512, -1)); // reply without cursor keeps the old one
    }
    @Test public void pauseRequiresFreshUnlockAndInvalidatesInFlightRequests() {
        DeviceLock lock = new DeviceLock(); lock.setMode(DeviceLock.ALWAYS); assertFalse(lock.isUnlocked()); assertFalse(lock.unlock());
        lock.resume(); assertFalse(lock.isUnlocked()); assertTrue(lock.unlock()); long old = lock.ticket(); assertTrue(lock.accepts(old));
        lock.pause(); assertFalse(lock.accepts(old)); assertFalse(lock.unlock());
        lock.resume(); assertFalse(lock.isUnlocked()); assertTrue(lock.unlock()); assertFalse(lock.accepts(old)); assertTrue(lock.accepts(lock.ticket()));
    }
}
