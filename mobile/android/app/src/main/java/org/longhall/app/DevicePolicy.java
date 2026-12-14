package org.longhall.app;

import java.net.URI;
import java.net.URISyntaxException;

/** Pure policy shared by the bridge and transport; no remote page ever receives the native bridge. */
final class DevicePolicy {
    // 0.26.23: afterLine - only the entries after the newest one the phone has, instead of the whole last page every 5 s
    private static final String HISTORY_QUERY = "(?:\\?limit=(?:400|[1-3][0-9]{2}|[1-9][0-9]?)(?:&(?:beforeLine|afterLine)=[0-9]{1,9})?)?";
    // 0.26.23: the session list waits on the hub for a change (version = the one the hub gave with the last list)
    private static final String HELD_TREE = "/api/tree\\?version=[0-9a-f]{6,40}-[0-9a-f]{6,40}&wait=(?:1[0-9]|[1-9])";
    /** A list request the hub may hold open; it runs on its own thread so it never delays other reads. */
    static boolean heldRead(String method, String path) { return "GET".equals(method) && path != null && path.matches(HELD_TREE); }
    static String origin(String input) {
        try {
            URI u = new URI(input);
            if (!"https".equals(u.getScheme()) || u.getHost() == null || u.getRawUserInfo() != null || u.getRawQuery() != null || u.getRawFragment() != null || (!u.getRawPath().isEmpty() && !u.getRawPath().equals("/")) || u.getPort() == 0 || u.getPort() < -1) throw new IllegalArgumentException();
            return new URI("https", null, u.getHost(), u.getPort(), null, null, null).toASCIIString();
        } catch (URISyntaxException | IllegalArgumentException e) { throw new IllegalArgumentException("Use the private HTTPS hub origin, without a path or credentials."); }
    }
    private static boolean safe(String path) {
        return path != null && path.startsWith("/") && !path.startsWith("//") && !path.contains("\\") && !path.contains("#") && !path.contains("..") && !path.contains("\r") && !path.contains("\n");
    }
    /** Routes the JavaScript UI may call through the bridge. */
    static boolean allowed(String method, String path) {
        if (!safe(path)) return false;
        if ("GET".equals(method)) {
            if (path.matches("/api/(devices/me|me|tree|permissions|notifications|settings/display|settings/coordinator|pins|mobile/install|limits/all)")) return true;
            if (path.matches(HELD_TREE)) return true;
            if (path.matches("/api/machines/[^/?]+/sessions/[^/?]+/usage")) return true;
            // 0.25.8: the session inbox (messages waiting for the session), shown in the session view
            if (path.matches("/api/machines/[^/?]+/sessions/[^/?]+/inbox")) return true;
            // 0.26.10: a thumbnail of an image uploaded to the session, as JSON (the hub allows a device only those)
            if (path.matches("/api/machines/[^/?]+/sessions/[^/?]+/image\\?upload=[0-9A-Za-z_.-]{1,120}&json=1")) return true;
            return path.matches("/api/machines/[^/?]+/sessions/[^/?]+(?:/(history|dialog))?" + HISTORY_QUERY);
        }
        return "POST".equals(method) && (path.equals("/api/devices/disconnect") || path.equals("/api/seen") || path.matches("/api/inbox/[0-9]{1,12}/cancel") || path.matches("/api/machines/[^/?]+/sessions/[^/?]+/(send|upload|dialog|agy-decision|restart|clear|kill)") || path.matches("/api/machines/[^/?]+/permissions/[^/?]+/respond"));
    }
    /** Read-only routes used only by the native background link; never reachable from JavaScript. */
    static boolean backgroundAllowed(String method, String path) {
        // 0.26.23: `quiet` (0.26.4, "Quiet while at the computer") was never let through here: with that setting on (the
        // default, 30 s) every request of the background link was refused inside the app ("Operation not available on
        // this device.") before it reached the hub, so the link stayed on "Reconnecting…" and raised no alerts
        return safe(path) && "GET".equals(method) && path.matches("/api/devices/attention\\?(?:after=[0-9]{1,18}&)?(?:quiet=[0-9]{1,4}&)?(?:state=[A-Za-z0-9_-]{1,64}&)?wait=[0-9]{1,2}");
    }
}
