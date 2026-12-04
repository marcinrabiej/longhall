package org.longhall.app;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Longhall version X.Y.Z -> Android versionCode X*1000000 + Y*1000 + Z (0.25.0 -> 25000). Same formula as app/build.gradle. */
final class VersionCode {
    private static final Pattern VERSION = Pattern.compile("(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})");
    static boolean valid(String version) { return version != null && VERSION.matcher(version).matches() && Integer.parseInt(version.split("\\.")[0]) <= 2000; }
    static int of(String version) {
        Matcher m = version == null ? null : VERSION.matcher(version);
        if (m == null || !m.matches() || Integer.parseInt(m.group(1)) > 2000) throw new IllegalArgumentException("Invalid Longhall version.");
        return Integer.parseInt(m.group(1)) * 1000000 + Integer.parseInt(m.group(2)) * 1000 + Integer.parseInt(m.group(3));
    }
    static boolean isNewer(long available, long current) { return available > 0 && available > current; }
}
