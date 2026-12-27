// SPDX-License-Identifier: Apache-2.0
/**
 * Typed bridge to first-party Capacitor Android plugins registered on
 * `window.Capacitor.Plugins`. Keeping this wrapper dependency-free means
 * `apps/web` needs zero `@capacitor/*` packages — desktop and hosted web
 * builds stay completely unaffected.
 */

export interface BluetoothPrinterDevice {
  name: string;
  address: string;
  bonded: boolean;
}

export interface BluetoothSupportStatus {
  supported: boolean;
  enabled: boolean;
}

export interface LoopbackOAuthStart {
  port: number;
  redirectUri: string;
}

export interface LoopbackOAuthCallback {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

interface BluetoothPrinterPlugin {
  isSupported(): Promise<BluetoothSupportStatus>;
  listPairedPrinters(): Promise<{ printers: BluetoothPrinterDevice[] }>;
  printEscPos(options: { address: string; dataBase64: string }): Promise<{ ok: boolean }>;
}

interface PrintBridgePlugin {
  printWebView(options: { jobName: string }): Promise<{ ok: boolean }>;
}

interface OAuthLoopbackPlugin {
  start(): Promise<LoopbackOAuthStart>;
  waitForCallback(options?: { timeoutMs?: number }): Promise<LoopbackOAuthCallback>;
  cancel(): Promise<void>;
}

interface FileSharePlugin {
  shareTextFile(options: {
    filename: string;
    content: string;
    mimeType: string;
  }): Promise<{ ok: boolean }>;
}

interface BrowserPlugin {
  open(options: { url: string; presentationStyle?: string }): Promise<void>;
  close(): Promise<void>;
}

interface CapacitorPlugins {
  BluetoothPrinter?: BluetoothPrinterPlugin;
  PrintBridge?: PrintBridgePlugin;
  OAuthLoopback?: OAuthLoopbackPlugin;
  FileShare?: FileSharePlugin;
  Browser?: BrowserPlugin;
}

function getPlugins(): CapacitorPlugins {
  if (typeof window === "undefined") return {};
  const cap = (window as unknown as { Capacitor?: { Plugins?: CapacitorPlugins } }).Capacitor;
  return cap?.Plugins ?? {};
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export async function isBluetoothSupported(): Promise<BluetoothSupportStatus> {
  const plugin = getPlugins().BluetoothPrinter;
  if (!plugin) return { supported: false, enabled: false };
  return plugin.isSupported();
}

export async function listBluetoothPrinters(): Promise<BluetoothPrinterDevice[]> {
  const plugin = getPlugins().BluetoothPrinter;
  if (!plugin) throw new Error("Bluetooth printer plugin is unavailable.");
  const result = await plugin.listPairedPrinters();
  return result.printers ?? [];
}

export async function printBluetoothEscPos(address: string, bytes: Uint8Array): Promise<void> {
  const plugin = getPlugins().BluetoothPrinter;
  if (!plugin) throw new Error("Bluetooth printer plugin is unavailable.");
  await plugin.printEscPos({ address, dataBase64: bytesToBase64(bytes) });
}

export async function printNativeWebView(jobName: string): Promise<void> {
  const plugin = getPlugins().PrintBridge;
  if (!plugin) {
    window.print();
    return;
  }
  await plugin.printWebView({ jobName });
}

export async function shareNativeTextFile(
  filename: string,
  content: string,
  mimeType = "text/csv",
): Promise<boolean> {
  const plugin = getPlugins().FileShare;
  if (!plugin) return false;
  await plugin.shareTextFile({ filename, content, mimeType });
  return true;
}

export async function startLoopbackOAuth(): Promise<LoopbackOAuthStart> {
  const plugin = getPlugins().OAuthLoopback;
  if (!plugin) throw new Error("Android OAuth loopback plugin is unavailable.");
  return plugin.start();
}

export async function waitLoopbackOAuth(timeoutMs = 5 * 60_000): Promise<LoopbackOAuthCallback> {
  const plugin = getPlugins().OAuthLoopback;
  if (!plugin) throw new Error("Android OAuth loopback plugin is unavailable.");
  return plugin.waitForCallback({ timeoutMs });
}

export async function cancelLoopbackOAuth(): Promise<void> {
  const plugin = getPlugins().OAuthLoopback;
  if (!plugin) return;
  await plugin.cancel();
}

export async function openExternalBrowser(url: string): Promise<void> {
  const plugin = getPlugins().Browser;
  if (plugin) {
    await plugin.open({ url });
    return;
  }
  window.location.assign(url);
}

export async function closeExternalBrowser(): Promise<void> {
  const plugin = getPlugins().Browser;
  if (!plugin) return;
  try {
    await plugin.close();
  } catch {
    // Closing Custom Tabs is a best-effort UX polish on Android.
  }
}
