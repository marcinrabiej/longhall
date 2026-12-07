package org.longhall.app;
import org.junit.Test;
import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.cert.Certificate;
import java.util.ArrayList;
import java.util.List;
import static org.junit.Assert.*;

/** 0.25.8: a dropped connection after sleep must not show the hub offline; writes are never sent twice. */
public class HubTransportTest {
    static final class Fake extends HttpsURLConnection {
        final IOException fail;
        Fake(URL url, IOException fail) { super(url); this.fail = fail; }
        @Override public int getResponseCode() throws IOException { if (fail != null) throw fail; return 200; }
        @Override public InputStream getInputStream() { return new ByteArrayInputStream("{\"ok\":true}".getBytes(StandardCharsets.UTF_8)); }
        @Override public OutputStream getOutputStream() { return new ByteArrayOutputStream(); }
        @Override public String getCipherSuite() { return ""; }
        @Override public Certificate[] getLocalCertificates() { return null; }
        @Override public Certificate[] getServerCertificates() { return null; }
        @Override public void disconnect() {}
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() {}
    }
    static HubTransport.ConnectionFactory sequence(List<URL> opened, IOException... failures) {
        return url -> { int n = opened.size(); opened.add(url); return new Fake(url, n < failures.length ? failures[n] : null); };
    }

    @Test public void aReadThatHitsADroppedConnectionIsTriedOnceMore() throws Exception {
        List<URL> opened = new ArrayList<>();
        HubTransport.Reply r = HubTransport.call("https://hub.example.com", "/api/tree", "GET", null, "t", 5000, sequence(opened, new IOException("unexpected end of stream")));
        assertEquals(200, r.status);
        assertTrue(r.body.getBoolean("ok"));
        assertEquals(2, opened.size());
    }
    @Test public void aSecondFailureIsReported() {
        List<URL> opened = new ArrayList<>();
        assertThrows(IOException.class, () -> HubTransport.call("https://hub.example.com", "/api/tree", "GET", null, "t", 5000, sequence(opened, new IOException("a"), new IOException("b"))));
        assertEquals(2, opened.size());
    }
    @Test public void aTimeoutIsNotRepeated() {
        List<URL> opened = new ArrayList<>();
        assertThrows(SocketTimeoutException.class, () -> HubTransport.call("https://hub.example.com", "/api/tree", "GET", null, "t", 5000, sequence(opened, new SocketTimeoutException("slow"))));
        assertEquals(1, opened.size());
    }
    @Test public void aWriteIsNeverSentTwice() {
        List<URL> opened = new ArrayList<>();
        assertThrows(IOException.class, () -> HubTransport.call("https://hub.example.com", "/api/machines/mac/sessions/s/send", "POST", new org.json.JSONObject().put("text", "hi"), "t", 5000, sequence(opened, new IOException("reset"))));
        assertEquals(1, opened.size());
    }
}
