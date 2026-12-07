package org.longhall.app;

import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.util.AttributeSet;
import android.util.Base64;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import androidx.core.view.inputmethod.InputContentInfoCompat;
import com.getcapacitor.CapacitorWebView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import org.json.JSONObject;

/**
 * 0.26.9: an image from the keyboard (its clipboard: a screenshot, a copied photo) goes into the message box. Android
 * keyboards insert images with commitContent, which the WebView does not offer for a plain text field, so the keyboard
 * said it cannot paste there. This view offers image types to the keyboard and hands the image to the page as an
 * ordinary paste event with the file, which the composer already takes (as a paste in the browser).
 */
public class LonghallWebView extends CapacitorWebView {
    static final int MAX_BYTES = 15 * 1024 * 1024;
    private static final String[] IMAGE_TYPES = { "image/png", "image/jpeg", "image/webp", "image/gif", "image/*" };

    public LonghallWebView(Context context, AttributeSet attrs) { super(context, attrs); }

    @Override public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        InputConnection ic = super.onCreateInputConnection(outAttrs);
        if (ic == null) return null;
        EditorInfoCompat.setContentMimeTypes(outAttrs, IMAGE_TYPES);
        return InputConnectionCompat.createWrapper(ic, outAttrs, this::commitImage);
    }

    private boolean commitImage(InputContentInfoCompat info, int flags, android.os.Bundle opts) {
        String type = info.getDescription().getMimeTypeCount() > 0 ? info.getDescription().getMimeType(0) : "";
        if (!pageType(type)) return false;
        if (Build.VERSION.SDK_INT >= 25 && (flags & InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0) {
            try { info.requestPermission(); } catch (Exception e) { return false; }
        }
        final Uri uri = info.getContentUri();
        new Thread(() -> {
            try {
                byte[] bytes = read(uri);
                if (bytes == null) return;
                String js = pasteScript(type, Base64.encodeToString(bytes, Base64.NO_WRAP));
                post(() -> evaluateJavascript(js, null));
            } catch (Exception ignored) {
                // the keyboard's image could not be read: nothing is pasted, as with a refused paste
            } finally {
                if (Build.VERSION.SDK_INT >= 25) try { info.releasePermission(); } catch (Exception ignored) {}
            }
        }, "longhall-paste").start();
        return true;
    }

    private byte[] read(Uri uri) throws Exception {
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) { out.write(buf, 0, n); if (out.size() > MAX_BYTES) return null; }
            return out.toByteArray();
        }
    }

    /** Only concrete image types reach the page (the keyboard names the type of what it inserts). */
    static boolean pageType(String type) { return type != null && type.matches("image/(png|jpeg|webp|gif)"); }

    /** A paste event with the image file on the focused element of the page. */
    static String pasteScript(String type, String base64) {
        String ext = type.substring("image/".length()).replace("jpeg", "jpg");
        return "(function(t,n,d){try{var b=atob(d),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);"
            + "var x=new DataTransfer();x.items.add(new File([u],n,{type:t}));var e=document.activeElement||document.body;"
            + "e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:x,bubbles:true,cancelable:true}));}catch(err){}})("
            + JSONObject.quote(type) + "," + JSONObject.quote("pasted-image." + ext) + "," + JSONObject.quote(base64) + ")";
    }
}
