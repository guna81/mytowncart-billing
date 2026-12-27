package com.mytowncart.billing;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;
import com.mytowncart.billing.plugins.BluetoothPrinterPlugin;
import com.mytowncart.billing.plugins.FileSharePlugin;
import com.mytowncart.billing.plugins.OAuthLoopbackPlugin;
import com.mytowncart.billing.plugins.PrintBridgePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BluetoothPrinterPlugin.class);
        registerPlugin(PrintBridgePlugin.class);
        registerPlugin(OAuthLoopbackPlugin.class);
        registerPlugin(FileSharePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
