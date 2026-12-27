package com.mytowncart.billing.plugins;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Bridges web printing to Android's native PrintManager so A4 invoices,
 * challans, and Save-as-PDF work reliably inside Android WebView.
 */
@CapacitorPlugin(name = "PrintBridge")
public class PrintBridgePlugin extends Plugin {
    @PluginMethod
    public void printWebView(PluginCall call) {
        String jobName = call.getString("jobName", "MyTownCart Billing");
        getActivity().runOnUiThread(() -> {
            try {
                WebView webView = getBridge().getWebView();
                PrintManager printManager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                if (printManager == null || webView == null) {
                    call.reject("Android print service is unavailable.");
                    return;
                }
                PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter(jobName);
                printManager.print(jobName, adapter, new PrintAttributes.Builder().build());
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Failed to open Android print dialog.");
            }
        });
    }
}
