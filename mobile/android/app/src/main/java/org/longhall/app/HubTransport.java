package org.longhall.app;

import org.json.JSONObject;
import javax.net.ssl.HttpsURLConnection;
import java.io.File;
import java.io.FileOutputStream;
import java.net.URL;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** Default platform TLS validation, no redirects, no WebView cookies, no credential logging. */
final class HubTransport {
    static final int DEFAULT_READ_TIMEOUT_MS = 20000;
    static final class Reply {
        final int status; final JSONObject body;
        Reply(int status, JSONObject body) { this.status = status; this.body = body; }
    }
    interface ConnectionFactory { HttpsURLConnection open(URL url) throws Exception; }
    static final ConnectionFactory PLATFORM = url -> (HttpsURLConnection) url.openConnection();

    static Reply call(String origin, String path, String method, JSONObject body, String token) throws Exception {
        return call(origin, path, method, body, token, DEFAULT_READ_TIMEOUT_MS, PLATFORM);
    }
    static Reply call(String origin, String path, String method, JSONObject body, String token, ConnectionFactory connections) throws Exception {
        return call(origin, path, method, body, token, DEFAULT_READ_TIMEOUT_MS, connections);
    }
    /** `readTimeoutMs` must exceed the hub's long-poll wait for attention requests. */
    static Reply call(String origin, String path, String method, JSONObject body, String token, int readTimeoutMs, ConnectionFactory connections) throws Exception {
        // 0.25.8: a GET that fails on the network (a pooled connection the Wi-Fi or Tailscale dropped while the phone
        // slept) is tried once more on a fresh connection before the app reports the hub unreachable. Writes are not
        // repeated: the hub may already have applied them.
        if (!"GET".equals(method)) return once(origin, path, method, body, token, readTimeoutMs, connections);
        try { return once(origin, path, method, body, token, readTimeoutMs, connections); }
        catch (java.net.SocketTimeoutException slow) { throw slow; }
        catch (java.io.IOException first) { return once(origin, path, method, body, token, readTimeoutMs, connections); }
    }
    private static Reply once(String origin, String path, String method, JSONObject body, String token, int readTimeoutMs, ConnectionFactory connections) throws Exception {
        String base = DevicePolicy.origin(origin);
        boolean exchange = "POST".equals(method) && "/api/devices/exchange".equals(path) && token == null;
        if (!DevicePolicy.allowed(method, path) && !DevicePolicy.backgroundAllowed(method, path) && !exchange) throw new IllegalArgumentException("Operation not available on this device.");
        HttpsURLConnection c = connections.open(new URL(base + path));
        c.setConnectTimeout(10000); c.setReadTimeout(readTimeoutMs); c.setInstanceFollowRedirects(false); c.setUseCaches(false); c.setRequestMethod(method);
        c.setRequestProperty("Accept", "application/json");
        if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
        try {
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                c.setRequestProperty("Content-Type", "application/json"); c.setDoOutput(true); c.setFixedLengthStreamingMode(bytes.length);
                try (var out = c.getOutputStream()) { out.write(bytes); }
            }
            int status = c.getResponseCode();
            if (status >= 300 && status < 400) throw new IllegalStateException("Hub redirected the request. Use its final HTTPS origin.");
            InputStream stream = status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (stream == null) return new Reply(status, new JSONObject());
            try (InputStream in = stream; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192]; int n;
                while ((n = in.read(buffer)) != -1) { if (out.size() + n > 8 * 1024 * 1024) throw new IllegalStateException("Hub response is too large."); out.write(buffer, 0, n); }
                String text = new String(out.toByteArray(), StandardCharsets.UTF_8);
                return new Reply(status, text.isEmpty() ? new JSONObject() : new JSONObject(text));
            }
        } finally { c.disconnect(); }
    }

    /**
     * Downloads the update APK from the paired origin without credentials. Exactly `size` bytes with the given SHA-256,
     * otherwise the partial file is deleted and the call throws.
     */
    static void download(String origin, String apkUrl, long size, String sha256, File destination, ConnectionFactory connections) throws Exception {
        String path = UpdatePolicy.apkPath(origin, apkUrl);
        UpdatePolicy.checkSize(size); UpdatePolicy.checkSha256(sha256);
        HttpsURLConnection c = connections.open(new URL(DevicePolicy.origin(origin) + path));
        c.setConnectTimeout(10000); c.setReadTimeout(30000); c.setInstanceFollowRedirects(false); c.setUseCaches(false); c.setRequestMethod("GET");
        c.setRequestProperty("Accept", "application/vnd.android.package-archive");
        boolean ok = false;
        try {
            int status = c.getResponseCode();
            if (status != 200) throw new IllegalStateException("The hub did not serve the update (HTTP " + status + ").");
            long length = c.getContentLengthLong();
            if (length >= 0 && length != size) throw new IllegalStateException("The update size does not match.");
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(destination)) {
                byte[] buffer = new byte[64 * 1024]; int n;
                while ((n = in.read(buffer)) != -1) {
                    total += n;
                    if (total > size) throw new IllegalStateException("The update size does not match.");
                    digest.update(buffer, 0, n); out.write(buffer, 0, n);
                }
                out.getFD().sync();
            }
            if (total != size) throw new IllegalStateException("The update size does not match.");
            if (!MessageDigest.isEqual(hex(digest.digest()).getBytes(StandardCharsets.US_ASCII), sha256.toLowerCase(java.util.Locale.ROOT).getBytes(StandardCharsets.US_ASCII))) throw new IllegalStateException("The update checksum does not match.");
            ok = true;
        } finally {
            c.disconnect();
            if (!ok) //noinspection ResultOfMethodCallIgnored
                destination.delete();
        }
    }
    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format(java.util.Locale.ROOT, "%02x", b));
        return out.toString();
    }
}
