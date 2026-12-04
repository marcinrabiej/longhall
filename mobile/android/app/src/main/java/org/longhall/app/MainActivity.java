package org.longhall.app;

import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LonghallDevicePlugin.class);
        super.onCreate(savedInstanceState);
        applyScreenshots(this);
        // 0.26.6: Back asks the page first (an open session goes back to the list, another tab to Sessions); only
        // when the page has nothing to close does Back leave the app as before
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                android.webkit.WebView web = getBridge() == null ? null : getBridge().getWebView();
                if (web == null) { leave(this); return; }
                web.evaluateJavascript("(function(){try{return !!(window.__longhallBack&&window.__longhallBack())}catch(e){return false}})()", r -> { if (!"true".equals(r)) leave(this); });
            }
        });
    }
    private void leave(OnBackPressedCallback cb) { cb.setEnabled(false); getOnBackPressedDispatcher().onBackPressed(); cb.setEnabled(true); }
    /** 0.25.3: screenshots are allowed unless "Block screenshots" is on in Settings (before: always blocked). */
    static void applyScreenshots(android.app.Activity a) {
        boolean block = a.getSharedPreferences("longhall-lock", MODE_PRIVATE).getBoolean("secureScreen", false);
        a.runOnUiThread(() -> { if (block) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE); else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE); });
    }
}
