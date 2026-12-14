package org.longhall.app;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.tls.HandshakeCertificates;
import okhttp3.tls.HeldCertificate;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import javax.net.ssl.HttpsURLConnection;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class HubTransportTest {
    @Test public void nativeHttpsPairingUsesJsonAndBearerWithoutRedirects() throws Exception {
        HeldCertificate cert = new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        var serverTls = new HandshakeCertificates.Builder().heldCertificate(cert).build();
        var trustedFixture = new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        try (MockWebServer server = new MockWebServer()) {
            server.useHttps(serverTls.sslSocketFactory(), false); server.start();
            String origin = "https://localhost:" + server.getPort();
            HubTransport.ConnectionFactory connection = url -> { var c = (HttpsURLConnection) url.openConnection(); c.setSSLSocketFactory(trustedFixture.sslSocketFactory()); return c; };
            server.enqueue(new MockResponse().setBody("{\"token\":\"synthetic-native-token\",\"device\":{\"id\":\"fixture-device\"}}"));
            var pair = HubTransport.call(origin, "/api/devices/exchange", "POST", new JSONObject().put("code", "synthetic-code").put("name", "Test device"), null, connection);
            assertEquals(200, pair.status); assertEquals("synthetic-native-token", pair.body.getString("token"));
            var exchange = server.takeRequest(); assertNull(exchange.getHeader("Authorization")); assertEquals("application/json", exchange.getHeader("Content-Type"));
            assertFalse(exchange.getBody().readUtf8().contains("transport"));
            server.enqueue(new MockResponse().setBody("{\"notifications\":[]}"));
            assertEquals(200, HubTransport.call(origin, "/api/notifications", "GET", null, pair.body.getString("token"), connection).status);
            assertEquals("Bearer synthetic-native-token", server.takeRequest().getHeader("Authorization"));
            server.enqueue(new MockResponse().setResponseCode(302).addHeader("Location", "https://other.example.com/api/notifications"));
            assertThrows(IllegalStateException.class, () -> HubTransport.call(origin, "/api/notifications", "GET", null, "synthetic-native-token", connection));
            assertEquals(3, server.getRequestCount());
            // Production default transport does not trust the fixture's private CA.
            server.enqueue(new MockResponse().setBody("{}"));
            assertThrows(Exception.class, () -> HubTransport.call(origin, "/api/notifications", "GET", null, "synthetic-native-token"));
            assertEquals(3, server.getRequestCount());
        }
    }
    /** 0.26.23: the hub gzips JSON answers; the platform transport asks for gzip itself and hands the app plain JSON. */
    @Test public void gzippedJsonIsAskedForAndReadAsJson() throws Exception {
        HeldCertificate cert = new HeldCertificate.Builder().addSubjectAlternativeName("localhost").build();
        var serverTls = new HandshakeCertificates.Builder().heldCertificate(cert).build();
        var trustedFixture = new HandshakeCertificates.Builder().addTrustedCertificate(cert.certificate()).build();
        try (MockWebServer server = new MockWebServer()) {
            server.useHttps(serverTls.sslSocketFactory(), false); server.start();
            String origin = "https://localhost:" + server.getPort();
            HubTransport.ConnectionFactory connection = url -> { var c = (HttpsURLConnection) url.openConnection(); c.setSSLSocketFactory(trustedFixture.sslSocketFactory()); return c; };
            StringBuilder names = new StringBuilder();
            for (int i = 0; i < 400; i++) names.append(i == 0 ? "" : ",").append("{\"name\":\"machine-").append(i).append("\",\"dirs\":[]}");
            String json = "{\"machines\":[" + names + "],\"version\":\"0a1b2c3d4e5f-6a7b8c9d0e1f\"}";
            okio.Buffer gz = new okio.Buffer();
            try (okio.BufferedSink sink = okio.Okio.buffer(new okio.GzipSink(gz))) { sink.writeUtf8(json); }
            assertTrue(gz.size() < json.length() / 4);
            server.enqueue(new MockResponse().setBody(gz).addHeader("Content-Type", "application/json").addHeader("Content-Encoding", "gzip").addHeader("Vary", "accept-encoding"));
            var tree = HubTransport.call(origin, "/api/tree", "GET", null, "synthetic-native-token", connection);
            assertEquals(200, tree.status); assertEquals(400, tree.body.getJSONArray("machines").length()); assertEquals("machine-399", tree.body.getJSONArray("machines").getJSONObject(399).getString("name"));
            assertTrue(String.valueOf(server.takeRequest().getHeader("Accept-Encoding")).contains("gzip"));
            // the list request the hub holds: allowed by the policy, its small plain answer read as before
            server.enqueue(new MockResponse().setBody("{\"unchanged\":true,\"version\":\"0a1b2c3d4e5f-6a7b8c9d0e1f\"}"));
            var held = HubTransport.call(origin, "/api/tree?version=0a1b2c3d4e5f-6a7b8c9d0e1f&wait=15", "GET", null, "synthetic-native-token", connection);
            assertEquals(200, held.status); assertTrue(held.body.getBoolean("unchanged"));
            assertEquals("/api/tree?version=0a1b2c3d4e5f-6a7b8c9d0e1f&wait=15", server.takeRequest().getPath());
        }
    }
}
