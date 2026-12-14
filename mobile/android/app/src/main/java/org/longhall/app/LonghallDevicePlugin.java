package org.longhall.app;

import android.os.SystemClock;

import android.Manifest;
import android.app.Activity;
import android.app.Application;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import com.journeyapps.barcodescanner.ScanIntentResult;
import com.journeyapps.barcodescanner.ScanOptions;
import org.json.JSONObject;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LonghallDevice", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
    @Permission(alias = "camera", strings = { Manifest.permission.CAMERA })
})
public final class LonghallDevicePlugin extends Plugin {
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** 0.25.8: reads run side by side, so one slow answer (a long transcript) does not hold up the next poll. */
    private final ExecutorService reads = Executors.newFixedThreadPool(3);
    /** 0.26.23: the session list request the hub holds open until something changes (up to 19 s). */
    private final ExecutorService held = Executors.newSingleThreadExecutor();
    private final DeviceLock session = new DeviceLock();
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean authenticating = false;
    private CredentialStore store;
    private String pairingLink;
    private boolean openNotifications;
    /** 0.26.6: the update notice was tapped - the page opens Settings at Install (state() or event openUpdate) */
    private boolean openUpdate;
    private volatile JSObject openSession;
    /** Our own scanner or a system dialog (permission, battery) covers the app: not a reason to lock. */
    private volatile boolean scanning, systemDialog;
    /** Set by onPause; the "locked" event goes out after the current main-thread message unless a notification tap restores the session. */
    private volatile boolean pendingLockEvent, unlockedBeforePause;
    private final HubLink.Listener linkListener = state -> main.post(() -> { if (session.isUnlocked()) notifyListeners("link", toJS(state)); });
    private final Application.ActivityLifecycleCallbacks scannerWatch = new Application.ActivityLifecycleCallbacks() {
        @Override public void onActivityPaused(Activity a) { if (a instanceof ScanActivity && !a.isFinishing() && scanning) { scanning = false; leave(); } }
        @Override public void onActivityCreated(Activity a, Bundle b) {}
        @Override public void onActivityStarted(Activity a) {}
        @Override public void onActivityResumed(Activity a) {}
        @Override public void onActivityStopped(Activity a) {}
        @Override public void onActivitySaveInstanceState(Activity a, Bundle b) {}
        @Override public void onActivityDestroyed(Activity a) {}
    };

    @Override public void load() {
        store = new CredentialStore(getContext());
        session.setMode(lockPrefs().getString("mode", DeviceLock.NEVER));
        receiveIntent(getActivity().getIntent());
        HubLink.setListener(linkListener);
        getActivity().getApplication().registerActivityLifecycleCallbacks(scannerWatch);
        if (HubLink.enabled(getContext()) && store.hasCredential()) HubLink.start(getContext());
    }
    /** Returns true when the intent is a valid "open session" tap from our own notification (and nothing else). */
    private boolean receiveIntent(Intent intent) {
        if (intent == null) return false;
        boolean other = false;
        if (intent.getData() != null && "longhall".equals(intent.getData().getScheme()) && "pair".equals(intent.getData().getHost())) {
            pairingLink = intent.getData().toString(); intent.setData(null); other = true;
        }
        if (intent.getBooleanExtra("openNotifications", false)) { openNotifications = true; intent.removeExtra("openNotifications"); other = true; }
        if (intent.getBooleanExtra(DeviceNotifications.EXTRA_OPEN_UPDATE, false)) { openUpdate = true; intent.removeExtra(DeviceNotifications.EXTRA_OPEN_UPDATE); other = true; }
        String machine = intent.getStringExtra(DeviceNotifications.EXTRA_MACHINE), sessionId = intent.getStringExtra(DeviceNotifications.EXTRA_SESSION), key = intent.getStringExtra(DeviceNotifications.EXTRA_KEY);
        intent.removeExtra(DeviceNotifications.EXTRA_MACHINE); intent.removeExtra(DeviceNotifications.EXTRA_SESSION); intent.removeExtra(DeviceNotifications.EXTRA_KEY);
        if (DeviceNotifications.validId(machine) && DeviceNotifications.validId(sessionId) && HubLink.intentKey(getContext()).equals(key)) {
            openSession = new JSObject().put("machine", machine).put("sessionId", sessionId);
            return !other;
        }
        return false;
    }
    @Override protected void handleOnNewIntent(Intent intent) {
        boolean open = receiveIntent(intent);
        if (open && pendingLockEvent && unlockedBeforePause) {
            // Tap on our notification while the app was open and unlocked: Android paused us only to deliver the intent.
            pendingLockEvent = false;
            session.restoreAfterNewIntent();
            JSObject target = openSession; openSession = null;
            notifyListeners("open", target);
            return;
        }
        if (!session.locksOnLeave()) {
            // no lock on leaving (0.25.3 lock modes): a notification tap just opens the session
            pendingLockEvent = false; resumeChecked();
            if (open && session.isUnlocked()) { JSObject target = openSession; openSession = null; notifyListeners("open", target); }
            return;
        }
        lockNow(); session.resume();
    }
    @Override protected void handleOnResume() {
        resumeChecked(); systemDialog = false; InstallResultReceiver.appVisible = true;
        // the app was running: the page listens; on a cold start (no listener yet) state() hands it over
        if (openUpdate && session.isUnlocked() && hasListeners("openUpdate")) { openUpdate = false; notifyListeners("openUpdate", new JSObject()); }
        try { DeviceNotifications.clearNotices(getContext()); } catch (RuntimeException ignored) { /* best effort */ }
        if (HubLink.enabled(getContext()) && store != null && store.hasCredential() && !HubLink.connected()) HubLink.start(getContext());
    }
    @Override protected void handleOnPause() {
        if (scanning || systemDialog) return;
        unlockedBeforePause = session.isUnlocked();
        if (!session.locksOnLeave()) { session.background(System.currentTimeMillis()); return; }
        session.pause();
        pendingLockEvent = true;
        main.post(() -> { if (pendingLockEvent) { pendingLockEvent = false; notifyListeners("locked", new JSObject()); } });
    }
    @Override protected void handleOnStop() { InstallResultReceiver.appVisible = false; if (!scanning) { systemDialog = false; leave(); } }
    @Override protected void handleOnDestroy() {
        lockNow(); io.shutdownNow(); reads.shutdownNow(); held.shutdownNow(); HubLink.clearListener(linkListener);
        getActivity().getApplication().unregisterActivityLifecycleCallbacks(scannerWatch);
    }
    private void lockNow() { pendingLockEvent = false; session.pause(); notifyListeners("locked", new JSObject()); }
    /** Leaving the app: locks in mode "always", otherwise only notes the time (mode "grace" locks on return after 5 minutes). */
    private void leave() { if (session.locksOnLeave()) lockNow(); else session.background(System.currentTimeMillis()); }
    /** Back in front: an expired grace period locks the app now; otherwise tell the page it may show the sessions. */
    private void resumeChecked() {
        if (session.resume(System.currentTimeMillis())) notifyListeners("locked", new JSObject());
        else if (session.isUnlocked()) notifyListeners("unlocked", new JSObject());
    }
    private android.content.SharedPreferences lockPrefs() { return getContext().getSharedPreferences("longhall-lock", android.content.Context.MODE_PRIVATE); }

    /** 0.25.3: "Block screenshots" (FLAG_SECURE), off by default. */
    @PluginMethod public void setSecureScreen(PluginCall call) {
        if (!requireUnlock(call)) return;
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        lockPrefs().edit().putBoolean("secureScreen", on).apply();
        MainActivity.applyScreenshots(getActivity());
        call.resolve(new JSObject().put("secureScreen", on));
    }
    /** 0.25.3: app lock mode - "always" (every time you leave), "grace" (after 5 minutes in the background), "never". */
    @PluginMethod public void setLockMode(PluginCall call) {
        if (!requireUnlock(call)) return;
        String mode = DeviceLock.validMode(call.getString("mode"));
        if (mode == null) { call.reject("Unknown lock mode.", "PARAMS"); return; }
        lockPrefs().edit().putString("mode", mode).apply();
        session.setMode(mode);
        call.resolve(new JSObject().put("lockMode", mode));
    }
    private boolean requireUnlock(PluginCall call) { if (session.isUnlocked()) return true; call.reject("Unlock Longhall first.", "LOCKED"); return false; }
    private static JSObject toJS(JSONObject json) { try { return JSObject.fromJSONObject(json); } catch (Exception e) { return new JSObject(); } }

    @PluginMethod public void state(PluginCall call) {
        var c = getContext();
        JSObject out = new JSObject().put("paired", store.hasCredential()).put("unlocked", session.isUnlocked())
            .put("notificationsEnabled", DeviceNotifications.prefs(c).getBoolean("enabled", false) && DeviceNotifications.permitted(c))
            .put("backgroundEnabled", HubLink.enabled(c))
            .put("version", AppUpdater.currentVersion(c)).put("versionCode", AppUpdater.currentCode(c)).put("lockMode", session.mode()).put("secureScreen", lockPrefs().getBoolean("secureScreen", false))
            .put("link", toJS(HubLink.state(c)));
        if (session.isUnlocked()) {
            out.put("pairingLink", pairingLink); pairingLink = null;
            out.put("openNotifications", openNotifications); openNotifications = false;
            out.put("openUpdate", openUpdate); openUpdate = false;
            out.put("openSession", openSession == null ? JSONObject.NULL : openSession); openSession = null;
            // the paired hub origin (never the token), for Settings
            if (store.hasCredential()) { try { out.put("hubUrl", store.read().getString("hubUrl")); } catch (Exception ignored) {} }
        } else out.put("openSession", JSONObject.NULL);
        call.resolve(out);
    }
    @PluginMethod public void unlock(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (authenticating) { call.reject("Authentication is already open.", "BUSY"); return; }
            int authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
            if (BiometricManager.from(getContext()).canAuthenticate(authenticators) != BiometricManager.BIOMETRIC_SUCCESS) { call.reject("Set a device screen lock or enroll strong biometrics in Android settings.", "NO_LOCK"); return; }
            authenticating = true;
            var prompt = new BiometricPrompt(getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) { authenticating = false; if (session.unlock()) call.resolve(); else call.reject("Return to Longhall and unlock again.", "LOCKED"); }
                @Override public void onAuthenticationError(int code, CharSequence message) { authenticating = false; call.reject("Authentication cancelled or unavailable. Try again.", "LOCKED"); }
            });
            prompt.authenticate(new BiometricPrompt.PromptInfo.Builder().setTitle("Unlock Longhall").setSubtitle("Use biometrics or your device screen lock").setAllowedAuthenticators(authenticators).build());
        });
    }
    @PluginMethod public void pair(PluginCall call) {
        if (!requireUnlock(call)) return;
        long started = session.ticket();
        io.execute(() -> {
            try {
                String hub = DevicePolicy.origin(call.getString("hubUrl", ""));
                String code = call.getString("code", ""), name = call.getString("name", "");
                if (!code.matches("[A-Za-z0-9_-]{43}")) throw new IllegalArgumentException("Invalid pairing code.");
                if (store.hasCredential()) throw new IllegalStateException("Disconnect the current hub before pairing another.");
                if (!session.accepts(started)) { call.reject("Unlock Longhall first.", "LOCKED"); return; }
                var result = HubTransport.call(hub, "/api/devices/exchange", "POST", new JSONObject().put("code", code).put("name", name), null);
                if (result.status != 200) { reply(call, result); return; }
                // Store even if the app was paused during exchange: a one-use code must not orphan the credential.
                store.save(new JSONObject().put("hubUrl", hub).put("token", result.body.getString("token")));
                HubLink.reset(getContext());
                if (!session.accepts(started)) { call.reject("Device paired. Unlock Longhall to continue.", "LOCKED"); return; }
                call.resolve(new JSObject().put("status", 200).put("body", new JSONObject().put("device", result.body.getJSONObject("device"))));
            } catch (Exception e) { call.reject(safeError(e), "PAIR_FAILED"); }
        });
    }
    private static volatile long lastLinkKick = -10_000;
    @PluginMethod public void request(PluginCall call) {
        if (!requireUnlock(call)) return;
        long started = session.ticket();
        boolean read = "GET".equals(call.getString("method", "GET")) && !"/api/notifications".equals(call.getString("path", ""));
        boolean waits = DevicePolicy.heldRead(call.getString("method", "GET"), call.getString("path", ""));
        (waits ? held : read ? reads : io).execute(() -> {
            try {
                String path = call.getString("path", ""), method = call.getString("method", "GET");
                if (!DevicePolicy.allowed(method, path)) throw new IllegalArgumentException("Operation not available on this device.");
                if (!store.hasCredential()) { reply(call, new HubTransport.Reply(401, new JSONObject().put("error", new JSONObject().put("code", "UNAUTHORIZED").put("message", "Pair this device first.")))); return; }
                var credential = store.read();
                if (!session.accepts(started)) { call.reject("Unlock Longhall first.", "LOCKED"); return; }
                var result = HubTransport.call(credential.getString("hubUrl"), path, method, call.getObject("body"), credential.getString("token"));
                // 0.26.11: the hub answers the app while the background link still waits out a retry ("Reconnecting…"):
                // wake it now (at most every 5 s)
                if (result.status != 401 && !HubLink.connected() && HubLink.enabled(getContext()) && SystemClock.elapsedRealtime() - lastLinkKick > 5000) {
                    lastLinkKick = SystemClock.elapsedRealtime();
                    HubLink.start(getContext());
                }
                if (result.status == 401 || (result.status == 200 && path.equals("/api/devices/disconnect"))) { if (store.clearIfCurrent(credential)) HubLink.reset(getContext()); }
                if (path.equals("/api/notifications") && result.status == 200 && store.isCurrent(credential)) DeviceNotifications.publish(getContext(), result.body);
                if (!session.accepts(started)) { call.reject("Unlock Longhall first.", "LOCKED"); return; }
                reply(call, result);
            } catch (Exception e) { call.reject(safeError(e), "REQUEST_FAILED"); }
        });
    }
    @PluginMethod public void forget(PluginCall call) {
        if (!requireUnlock(call)) return;
        session.invalidate(); store.clear(); HubLink.reset(getContext()); call.resolve();
    }

    /** Compatibility wrapper: `background` now means the live link (foreground service). */
    @PluginMethod public void configureNotifications(PluginCall call) {
        if (!requireUnlock(call)) return;
        if (call.getBoolean("enabled", false) && Build.VERSION.SDK_INT >= 33 && !DeviceNotifications.permitted(getContext())) { askPermission("notifications", call, "notificationPermission"); return; }
        notificationPermission(call);
    }
    @PermissionCallback private void notificationPermission(PluginCall call) {
        systemDialog = false;
        boolean enabled = call.getBoolean("enabled", false) && DeviceNotifications.permitted(getContext());
        boolean background = enabled && call.getBoolean("background", false) && store.hasCredential();
        DeviceNotifications.configure(getContext(), enabled);
        HubLink.configure(getContext(), background, null);
        call.resolve(new JSObject().put("enabled", enabled).put("background", background));
    }
    @PluginMethod public void configureLink(PluginCall call) {
        if (!requireUnlock(call)) return;
        Boolean done = call.getBoolean("doneNotices");
        if (done != null) HubLink.setDoneNotices(getContext(), done);
        Integer quiet = call.getInt("deskQuietSec");
        if (quiet != null && (quiet < 0 || quiet > HubLink.MAX_DELAY_SEC)) { call.reject("deskQuietSec must be between 0 and 3600.", "INVALID"); return; }
        if (quiet != null) HubLink.setDeskQuietSec(getContext(), quiet);
        Integer delay = call.getInt("delaySec");
        if (delay != null && (delay < 0 || delay > HubLink.MAX_DELAY_SEC)) { call.reject("delaySec must be between 0 and 3600.", "INVALID"); return; }
        boolean enabled = call.getBoolean("enabled", false);
        if (enabled && !store.hasCredential()) { call.reject("Pair this device first.", "NOT_PAIRED"); return; }
        if (enabled && Build.VERSION.SDK_INT >= 33 && !DeviceNotifications.permitted(getContext())) { askPermission("notifications", call, "linkPermission"); return; }
        linkPermission(call);
    }
    @PermissionCallback private void linkPermission(PluginCall call) {
        systemDialog = false;
        boolean wanted = call.getBoolean("enabled", false), enabled = wanted && DeviceNotifications.permitted(getContext());
        HubLink.configure(getContext(), enabled, call.getInt("delaySec"));
        JSONObject state = HubLink.state(getContext());
        if (wanted && !enabled) try { state.put("lastError", "Allow notifications for Longhall to get live alerts."); } catch (Exception ignored) {}
        call.resolve(toJS(state));
    }
    @PluginMethod public void requestBatteryExemption(PluginCall call) {
        if (!requireUnlock(call)) return;
        if (HubLink.batteryExempt(getContext())) { call.resolve(new JSObject().put("batteryExempt", true)); return; }
        systemDialog = true;
        try {
            startActivityForResult(call, new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName())), "batteryResult");
        } catch (ActivityNotFoundException e) {
            systemDialog = false;
            call.reject("Open Android settings > Battery and allow Longhall to run without restrictions.", "UNAVAILABLE");
        }
    }
    @ActivityCallback private void batteryResult(PluginCall call, ActivityResult result) {
        systemDialog = false;
        if (call == null) return;
        boolean exempt = HubLink.batteryExempt(getContext());
        HubLink.notifyChanged(getContext());
        call.resolve(new JSObject().put("batteryExempt", exempt));
    }

    @PluginMethod public void checkUpdate(PluginCall call) {
        if (!requireUnlock(call)) return;
        long started = session.ticket();
        io.execute(() -> {
            try {
                if (!store.hasCredential()) throw new IllegalStateException("Pair this device first.");
                JSONObject result = AppUpdater.check(getContext(), store.read().getString("hubUrl"), HubTransport.PLATFORM);
                if (!session.accepts(started)) { call.reject("Unlock Longhall first.", "LOCKED"); return; }
                call.resolve(toJS(result));
            } catch (Exception e) { call.reject(safeError(e), "UPDATE_CHECK_FAILED"); }
        });
    }
    @PluginMethod public void installUpdate(PluginCall call) {
        if (!requireUnlock(call)) return;
        if (!getContext().getPackageManager().canRequestPackageInstalls()) {
            call.resolve(new JSObject().put("status", "permission"));
            try { getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()))); }
            catch (ActivityNotFoundException ignored) {}
            return;
        }
        long started = session.ticket();
        io.execute(() -> {
            try {
                if (!store.hasCredential()) throw new IllegalStateException("Pair this device first.");
                String hub = store.read().getString("hubUrl");
                AppUpdater.Offer offer = AppUpdater.fetch(hub, HubTransport.PLATFORM);
                if (offer == null) throw new IllegalStateException("The hub does not offer an app update.");
                File apk = AppUpdater.download(getContext(), hub, offer, HubTransport.PLATFORM);
                if (!session.accepts(started)) { //noinspection ResultOfMethodCallIgnored
                    apk.delete(); call.reject("Unlock Longhall first.", "LOCKED"); return; }
                AppUpdater.install(getContext(), apk);
                call.resolve(new JSObject().put("status", "installing"));
            } catch (Exception e) { call.reject(safeError(e), "UPDATE_FAILED"); }
        });
    }

    @PluginMethod public void scanPairingCode(PluginCall call) {
        if (!requireUnlock(call)) return;
        if (getPermissionState("camera") != PermissionState.GRANTED) { askPermission("camera", call, "cameraPermission"); return; }
        startScanner(call);
    }
    @PermissionCallback private void cameraPermission(PluginCall call) {
        systemDialog = false;
        if (getPermissionState("camera") != PermissionState.GRANTED) { call.reject("Allow camera access to scan the pairing code.", "CAMERA_DENIED"); return; }
        startScanner(call);
    }
    private void startScanner(PluginCall call) {
        if (!session.isUnlocked()) { call.reject("Unlock Longhall first.", "LOCKED"); return; }
        ScanOptions options = new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("Scan the pairing QR code from the Longhall Phone page")
            .setBeepEnabled(false).setOrientationLocked(false).setCaptureActivity(ScanActivity.class);
        scanning = true;
        startActivityForResult(call, options.createScanIntent(getContext()), "scanResult");
    }
    @ActivityCallback private void scanResult(PluginCall call, ActivityResult result) {
        scanning = false;
        if (call == null) return;
        if (!session.isUnlocked()) { call.reject("Unlock Longhall first.", "LOCKED"); return; }
        ScanIntentResult scan = ScanIntentResult.parseActivityResult(result.getResultCode(), result.getData());
        String text = scan.getContents();
        if (text == null) { call.reject("Scanning cancelled.", "CANCELLED"); return; }
        if (text.length() > 2048) { call.reject("This QR code is not a Longhall pairing code.", "INVALID"); return; }
        call.resolve(new JSObject().put("text", text));
    }

    private void askPermission(String alias, PluginCall call, String callback) { systemDialog = true; requestPermissionForAlias(alias, call, callback); }
    private void reply(PluginCall call, HubTransport.Reply result) { call.resolve(new JSObject().put("status", result.status).put("body", result.body)); }
    private String safeError(Exception e) { return e instanceof IllegalArgumentException || e instanceof IllegalStateException ? e.getMessage() : "Could not reach or verify the HTTPS hub. Check your private connection and certificate."; }
}
