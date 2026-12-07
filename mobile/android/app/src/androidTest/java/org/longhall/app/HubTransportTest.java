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
}
