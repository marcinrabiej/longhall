package org.longhall.app;

import static org.junit.Assert.*;
import org.junit.Test;

public class DeviceLockTest {
    @Test public void neverModeOpensWithoutUnlockButOnlyInForeground() {
        DeviceLock l = new DeviceLock();
        assertEquals(DeviceLock.NEVER, l.mode());
        assertFalse("not in front yet", l.isUnlocked());
        l.resume(0); assertTrue(l.isUnlocked());
        assertFalse(l.locksOnLeave());
        long t = l.ticket(); l.background(10); assertFalse(l.isUnlocked()); assertFalse(l.accepts(t));
        assertFalse(l.resume(10 + DeviceLock.GRACE_MS * 10)); assertTrue(l.isUnlocked()); assertTrue("ticket survives a trip away", l.accepts(t));
    }
    @Test public void graceModeLocksOnlyAfterFiveMinutesAway() {
        DeviceLock l = new DeviceLock(); l.setMode(DeviceLock.GRACE);
        l.resume(0); assertFalse(l.isUnlocked()); assertTrue(l.unlock());
        l.background(1000); assertFalse(l.resume(1000 + DeviceLock.GRACE_MS)); assertTrue(l.isUnlocked());
        long t = l.ticket();
        l.background(5000); assertTrue("expired", l.resume(5001 + DeviceLock.GRACE_MS)); assertFalse(l.isUnlocked()); assertFalse(l.accepts(t));
    }
    @Test public void alwaysModeKeepsTheOldBehaviour() {
        DeviceLock l = new DeviceLock(); l.setMode(DeviceLock.ALWAYS);
        assertTrue(l.locksOnLeave());
        l.resume(0); assertTrue(l.unlock()); long t = l.ticket();
        l.pause(); l.resume(1); assertFalse(l.isUnlocked()); assertFalse(l.accepts(t));
        l.setMode("bogus"); assertEquals(DeviceLock.ALWAYS, l.mode());
        assertNull(DeviceLock.validMode("bogus"));
    }
}
