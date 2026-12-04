package org.longhall.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Token and hub origin are encrypted together. Only ciphertext/IV reach app-private preferences. */
final class CredentialStore {
    private static final Object LOCK = new Object();
    private final SharedPreferences prefs;
    private final String alias;
    CredentialStore(Context context) { this(context, "longhall-device", "longhall-device-key"); }
    CredentialStore(Context context, String name, String alias) { prefs = context.getSharedPreferences(name, Context.MODE_PRIVATE); this.alias = alias; }
    boolean hasCredential() { synchronized (LOCK) { return prefs.contains("ciphertext"); } }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (store.containsAlias(alias)) return (SecretKey) store.getKey(alias, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        // No per-use authentication requirement: the explicitly enabled notification worker must read in background.
        // Foreground access is separately gated by BiometricPrompt in LonghallDevicePlugin.
        generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }
    void save(JSONObject credential) throws Exception { synchronized (LOCK) {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.ENCRYPT_MODE, key());
        byte[] encrypted = cipher.doFinal(credential.toString().getBytes(StandardCharsets.UTF_8));
        if (!prefs.edit().putString("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP)).putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP)).commit()) throw new IllegalStateException("Could not save device credential.");
    }
    }
    JSONObject read() throws Exception { synchronized (LOCK) {
        if (!hasCredential()) throw new IllegalStateException("Pair this device first.");
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(prefs.getString("iv", ""), Base64.NO_WRAP)));
            return new JSONObject(new String(cipher.doFinal(Base64.decode(prefs.getString("ciphertext", ""), Base64.NO_WRAP)), StandardCharsets.UTF_8));
        } catch (Exception e) { clear(); throw new IllegalStateException("Device credential is unavailable. Pair again."); }
    }
    }
    void clear() { synchronized (LOCK) {
        prefs.edit().clear().commit();
        try { KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null); store.deleteEntry(alias); } catch (Exception ignored) {}
    }
    }
    boolean isCurrent(JSONObject credential) { synchronized (LOCK) {
        try { return hasCredential() && read().getString("token").equals(credential.getString("token")); }
        catch (Exception ignored) { return false; }
    } }
    boolean clearIfCurrent(JSONObject credential) { synchronized (LOCK) {
        if (!isCurrent(credential)) return false;
        clear(); return true;
    } }
}
