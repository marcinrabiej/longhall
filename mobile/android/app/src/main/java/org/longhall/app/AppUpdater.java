package org.longhall.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/** Self-update from the paired hub: offer check, verified download and PackageInstaller hand-off (system confirmation). */
final class AppUpdater {
    static final String ACTION_INSTALL_STATUS = "org.longhall.app.INSTALL_STATUS";
    static final class Offer {
        final String apkUrl, version, sha256; final long versionCode, size;
        Offer(String apkUrl, String version, long versionCode, String sha256, long size) { this.apkUrl = apkUrl; this.version = version; this.versionCode = versionCode; this.sha256 = sha256; this.size = size; }
    }

    static PackageInfo self(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0); }
        catch (PackageManager.NameNotFoundException e) { throw new IllegalStateException(e); }
    }
    static long currentCode(Context c) { return self(c).getLongVersionCode(); }
    static String currentVersion(Context c) { String v = self(c).versionName; return v == null ? "" : v; }

    /** GET /api/mobile/install on the paired origin (no credential needed). Null when the hub serves no APK. */
    static Offer fetch(String hub, HubTransport.ConnectionFactory connections) throws Exception {
        HubTransport.Reply reply = HubTransport.call(hub, "/api/mobile/install", "GET", null, null, HubTransport.DEFAULT_READ_TIMEOUT_MS, connections);
        if (reply.status != 200) throw new IllegalStateException("Could not check the hub for an app update.");
        JSONObject b = reply.body;
        if (b.isNull("apkUrl") || b.isNull("version") || b.isNull("versionCode")) return null;
        String version = b.optString("version", "");
        if (!VersionCode.valid(version)) return null;
        return new Offer(b.optString("apkUrl", ""), version, b.optLong("versionCode", 0), b.isNull("sha256") ? null : b.optString("sha256"), b.optLong("size", 0));
    }

    /** `{ current: {version, versionCode}, available: {version, versionCode, size} | null }` */
    static JSONObject check(Context c, String hub, HubTransport.ConnectionFactory connections) throws Exception {
        Offer offer = fetch(hub, connections);
        long current = currentCode(c);
        JSONObject out = new JSONObject().put("current", new JSONObject().put("version", currentVersion(c)).put("versionCode", current));
        if (offer != null && VersionCode.isNewer(offer.versionCode, current)) {
            out.put("available", new JSONObject().put("version", offer.version).put("versionCode", offer.versionCode).put("size", offer.size));
            notifyIfNewer(c, offer.version, offer.versionCode);
        } else out.put("available", JSONObject.NULL);
        return out;
    }

    static void notifyIfNewer(Context c, String version, long versionCode) {
        if (!VersionCode.valid(version) || !VersionCode.isNewer(versionCode, currentCode(c))) return;
        if (HubLink.claimUpdateNotice(c, versionCode)) DeviceNotifications.postUpdateAvailable(c, version);
    }

    /** Downloads and verifies the offered APK; returns the file in app-private cache. */
    static File download(Context c, String hub, Offer offer, HubTransport.ConnectionFactory connections) throws Exception {
        if (!VersionCode.isNewer(offer.versionCode, currentCode(c))) throw new IllegalStateException("Longhall is already up to date.");
        UpdatePolicy.apkPath(hub, offer.apkUrl); UpdatePolicy.checkSize(offer.size); UpdatePolicy.checkSha256(offer.sha256);
        File dir = new File(c.getCacheDir(), "updates");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("Could not prepare the update download.");
        File[] old = dir.listFiles(); if (old != null) for (File f : old) //noinspection ResultOfMethodCallIgnored
            f.delete();
        File apk = new File(dir, "longhall-" + offer.versionCode + ".apk");
        HubTransport.download(hub, offer.apkUrl, offer.size, offer.sha256, apk, connections);
        PackageInfo info = c.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
        if (info == null || !c.getPackageName().equals(info.packageName) || info.getLongVersionCode() != offer.versionCode) {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
            throw new IllegalStateException("The downloaded file is not the advertised Longhall update.");
        }
        return apk;
    }

    /** Hands the verified APK to PackageInstaller; Android shows its own confirmation. */
    static void install(Context c, File apk) throws Exception {
        PackageInstaller installer = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(c.getPackageName());
        params.setSize(apk.length());
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("longhall.apk", 0, apk.length())) {
                byte[] buffer = new byte[64 * 1024]; int n;
                while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                session.fsync(out);
            }
            Intent status = new Intent(c, InstallResultReceiver.class).setAction(ACTION_INSTALL_STATUS);
            // Mutable is required: the installer adds its status extras. The intent is explicit and the receiver is not exported.
            PendingIntent pending = PendingIntent.getBroadcast(c, id, status, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
            session.commit(pending.getIntentSender());
        } catch (Exception e) {
            installer.abandonSession(id);
            throw e;
        } finally {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
        }
    }
}
