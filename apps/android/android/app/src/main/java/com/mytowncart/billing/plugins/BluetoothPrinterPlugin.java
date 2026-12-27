package com.mytowncart.billing.plugins;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.io.OutputStream;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * First-party Bluetooth Classic SPP (RFCOMM) thermal printer plugin for
 * 58mm / 80mm ESC/POS printers.
 */
@CapacitorPlugin(
    name = "BluetoothPrinter",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
            }
        )
    }
)
public class BluetoothPrinterPlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();

    private BluetoothAdapter getAdapter() {
        BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        if (manager != null && manager.getAdapter() != null) {
            return manager.getAdapter();
        }
        return BluetoothAdapter.getDefaultAdapter();
    }

    private boolean needsRuntimeBluetoothPermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && getPermissionState("bluetooth") != PermissionState.GRANTED;
    }

    @PluginMethod
    public void isSupported(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        JSObject ret = new JSObject();
        ret.put("supported", adapter != null);
        ret.put("enabled", adapter != null && adapter.isEnabled());
        call.resolve(ret);
    }

    @PluginMethod
    public void listPairedPrinters(PluginCall call) {
        if (needsRuntimeBluetoothPermission()) {
            requestPermissionForAlias("bluetooth", call, "onListPermissionResult");
            return;
        }
        resolvePairedPrinters(call);
    }

    @PermissionCallback
    private void onListPermissionResult(PluginCall call) {
        if (needsRuntimeBluetoothPermission()) {
            call.reject("Bluetooth permission is required to list paired printers.", "PERMISSION_DENIED");
            return;
        }
        resolvePairedPrinters(call);
    }

    @SuppressLint("MissingPermission")
    private void resolvePairedPrinters(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device.", "UNSUPPORTED");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth is turned off.", "BLUETOOTH_OFF");
            return;
        }
        JSArray list = new JSArray();
        Set<BluetoothDevice> bonded = adapter.getBondedDevices();
        if (bonded != null) {
            for (BluetoothDevice device : bonded) {
                JSObject item = new JSObject();
                String name = device.getName();
                item.put("name", (name != null && !name.trim().isEmpty()) ? name : device.getAddress());
                item.put("address", device.getAddress());
                item.put("bonded", true);
                list.put(item);
            }
        }
        JSObject ret = new JSObject();
        ret.put("printers", list);
        call.resolve(ret);
    }

    @PluginMethod
    public void printEscPos(PluginCall call) {
        String address = call.getString("address");
        String dataBase64 = call.getString("dataBase64");
        if (address == null || address.trim().isEmpty()) {
            call.reject("Missing printer Bluetooth address.", "INVALID_ARGS");
            return;
        }
        if (dataBase64 == null || dataBase64.isEmpty()) {
            call.reject("Missing ESC/POS print payload.", "INVALID_ARGS");
            return;
        }
        if (needsRuntimeBluetoothPermission()) {
            requestPermissionForAlias("bluetooth", call, "onPrintPermissionResult");
            return;
        }
        runPrint(call, address.trim(), dataBase64);
    }

    @PermissionCallback
    private void onPrintPermissionResult(PluginCall call) {
        if (needsRuntimeBluetoothPermission()) {
            call.reject("Bluetooth permission is required to print receipts.", "PERMISSION_DENIED");
            return;
        }
        String address = call.getString("address", "").trim();
        String dataBase64 = call.getString("dataBase64", "");
        runPrint(call, address, dataBase64);
    }

    @SuppressLint("MissingPermission")
    private void runPrint(PluginCall call, String address, String dataBase64) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("Bluetooth is not supported on this device.", "UNSUPPORTED");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth is turned off.", "BLUETOOTH_OFF");
            return;
        }
        final byte[] payload;
        try {
            payload = Base64.decode(dataBase64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("Invalid base64 print payload.", "INVALID_ARGS");
            return;
        }

        ioExecutor.execute(() -> {
            BluetoothSocket socket = null;
            try {
                BluetoothDevice device = adapter.getRemoteDevice(address);
                if (adapter.isDiscovering()) {
                    adapter.cancelDiscovery();
                }
                socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                try {
                    socket.connect();
                } catch (IOException primaryErr) {
                    // Some budget thermal printers reject secure SDP and require insecure RFCOMM.
                    try {
                        socket.close();
                    } catch (IOException ignored) {}
                    socket = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
                    socket.connect();
                }

                OutputStream out = socket.getOutputStream();
                int offset = 0;
                int chunkSize = 512;
                while (offset < payload.length) {
                    int len = Math.min(chunkSize, payload.length - offset);
                    out.write(payload, offset, len);
                    offset += len;
                }
                out.flush();
                // Allow printer buffer to drain before closing RFCOMM channel.
                try {
                    Thread.sleep(250);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }

                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                String msg = e.getMessage() != null ? e.getMessage() : "Could not connect to Bluetooth printer.";
                call.reject(msg, "CONNECT_FAILED");
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {}
                }
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }
}
