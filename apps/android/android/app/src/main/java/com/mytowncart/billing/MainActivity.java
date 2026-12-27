package com.mytowncart.billing;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.mytowncart.billing.plugins.BluetoothPrinterPlugin;
import com.mytowncart.billing.plugins.FileSharePlugin;
import com.mytowncart.billing.plugins.OAuthLoopbackPlugin;
import com.mytowncart.billing.plugins.PrintBridgePlugin;

public class MainActivity extends BridgeActivity {
    private static final int LIGHT_SURFACE_COLOR = Color.parseColor("#F8FAFC");

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BluetoothPrinterPlugin.class);
        registerPlugin(PrintBridgePlugin.class);
        registerPlugin(OAuthLoopbackPlugin.class);
        registerPlugin(FileSharePlugin.class);
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.setStatusBarColor(LIGHT_SURFACE_COLOR);
        window.setNavigationBarColor(LIGHT_SURFACE_COLOR);
        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(window, window.getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(true);
            controller.setAppearanceLightNavigationBars(true);
        }

        // Android 15+ enforces edge-to-edge by default; inset the root content
        // view so the status bar, display cutout, gesture bar, and keyboard
        // never overlap the WebView.
        View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(LIGHT_SURFACE_COLOR);
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                v.setPadding(
                    bars.left,
                    bars.top,
                    bars.right,
                    Math.max(bars.bottom, ime.bottom)
                );
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(content);
        }
    }
}
