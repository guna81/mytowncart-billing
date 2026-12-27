package com.mytowncart.billing.plugins;

import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Ephemeral 127.0.0.1 HTTP callback listener for RFC 8252 native OAuth 2.1
 * sign-in via Chrome Custom Tabs. Works directly with MyTownCart backend's
 * existing loopback redirect_uri policy without any backend changes.
 */
@CapacitorPlugin(name = "OAuthLoopback")
public class OAuthLoopbackPlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private ServerSocket serverSocket;

    private synchronized void closeServer() {
        if (serverSocket != null) {
            try {
                serverSocket.close();
            } catch (IOException ignored) {}
            serverSocket = null;
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        closeServer();
        try {
            ServerSocket sock = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
            int port = sock.getLocalPort();
            synchronized (this) {
                this.serverSocket = sock;
            }
            JSObject ret = new JSObject();
            ret.put("port", port);
            ret.put("redirectUri", "http://127.0.0.1:" + port + "/callback");
            call.resolve(ret);
        } catch (IOException e) {
            call.reject("Could not start local OAuth listener: " + e.getMessage());
        }
    }

    @PluginMethod
    public void waitForCallback(PluginCall call) {
        int timeoutMs = call.getInt("timeoutMs", 300_000);
        ServerSocket sock;
        synchronized (this) {
            sock = this.serverSocket;
        }
        if (sock == null || sock.isClosed()) {
            call.reject("OAuth listener is not started.");
            return;
        }

        executor.execute(() -> {
            try {
                sock.setSoTimeout(timeoutMs);
                try (Socket client = sock.accept()) {
                    client.setSoTimeout(5_000);
                    BufferedReader reader = new BufferedReader(
                        new InputStreamReader(client.getInputStream(), StandardCharsets.UTF_8)
                    );
                    String requestLine = reader.readLine();
                    String pathAndQuery = "/callback";
                    if (requestLine != null) {
                        String[] parts = requestLine.split(" ");
                        if (parts.length >= 2) {
                            pathAndQuery = parts[1];
                        }
                    }

                    Uri uri = Uri.parse("http://127.0.0.1" + pathAndQuery);
                    JSObject ret = new JSObject();
                    putIfPresent(ret, "code", uri.getQueryParameter("code"));
                    putIfPresent(ret, "state", uri.getQueryParameter("state"));
                    putIfPresent(ret, "error", uri.getQueryParameter("error"));
                    putIfPresent(ret, "errorDescription", uri.getQueryParameter("error_description"));

                    String html = "<!doctype html><html><head><meta charset='utf-8'>"
                        + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                        + "<title>MyTownCart Billing</title>"
                        + "<script>window.location.replace('com.mytowncart.billing://oauth-done');</script>"
                        + "</head><body style='font-family:sans-serif;text-align:center;padding:40px'>"
                        + "<h3>Sign-in complete</h3>"
                        + "<p>Returning to MyTownCart Billing...</p>"
                        + "<p><a href='com.mytowncart.billing://oauth-done'>Open app</a></p>"
                        + "</body></html>";
                    byte[] body = html.getBytes(StandardCharsets.UTF_8);
                    String header = "HTTP/1.1 200 OK\r\n"
                        + "Content-Type: text/html; charset=utf-8\r\n"
                        + "Content-Length: " + body.length + "\r\n"
                        + "Connection: close\r\n\r\n";
                    OutputStream out = client.getOutputStream();
                    out.write(header.getBytes(StandardCharsets.US_ASCII));
                    out.write(body);
                    out.flush();

                    call.resolve(ret);
                }
            } catch (SocketTimeoutException e) {
                call.reject("Sign-in timed out.", "TIMEOUT");
            } catch (IOException e) {
                call.reject("Sign-in was cancelled.", "CANCELLED");
            } finally {
                closeServer();
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        closeServer();
        call.resolve();
    }

    private static void putIfPresent(JSObject obj, String key, String value) {
        if (value != null && !value.isEmpty()) {
            obj.put(key, value);
        }
    }

    @Override
    protected void handleOnDestroy() {
        closeServer();
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
