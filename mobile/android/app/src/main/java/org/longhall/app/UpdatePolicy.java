package org.longhall.app;

import java.net.URI;

/** Rules for a self-update offer: the APK comes only from the paired hub origin, with an advertised size and SHA-256. Pure Java. */
final class UpdatePolicy {
    static final long MAX_APK_BYTES = 200L * 1024 * 1024;
    private static final String APK_PATH = "/downloads/[A-Za-z0-9._-]{1,100}\\.apk";

    /** Returns the request path of `apkUrl` when it is on exactly the paired origin, else throws. */
    static String apkPath(String pairedOrigin, String apkUrl) {
        try {
            URI paired = new URI(DevicePolicy.origin(pairedOrigin));
            URI u = new URI(apkUrl);
            boolean sameOrigin = "https".equals(u.getScheme()) && u.getHost() != null && u.getRawUserInfo() == null
                && u.getHost().equalsIgnoreCase(paired.getHost()) && port(u) == port(paired);
            if (!sameOrigin || u.getRawQuery() != null || u.getRawFragment() != null || u.getRawPath() == null || !u.getRawPath().matches(APK_PATH)) throw new IllegalArgumentException();
            return u.getRawPath();
        } catch (Exception e) { throw new IllegalArgumentException("The update is not offered by the paired hub."); }
    }
    private static int port(URI u) { return u.getPort() == -1 ? 443 : u.getPort(); }
    static void checkSize(long size) { if (size <= 0 || size > MAX_APK_BYTES) throw new IllegalArgumentException("The update has an invalid size."); }
    static void checkSha256(String hex) { if (hex == null || !hex.matches("[0-9a-fA-F]{64}")) throw new IllegalArgumentException("The update has no valid checksum."); }
}
