// SPDX-License-Identifier: Apache-2.0
/**
 * Download or share a generated text/CSV file.
 * - On Android APK (Capacitor WebView), `<a download href="blob:...">` is a
 *   no-op, so we hand the file to the native FileShare plugin (FileProvider +
 *   Android Share/Save sheet).
 * - On Web and Desktop, we trigger a standard Blob object-URL download.
 */
import { shareNativeTextFile } from "./android/bridge";
import { isAndroidApp } from "./hosted/mode";

export function downloadTextFile(
  filename: string,
  content: string,
  mimeType = "text/csv;charset=utf-8",
): void {
  if (isAndroidApp()) {
    void shareNativeTextFile(filename, content, mimeType.split(";")[0] || "text/csv").catch(() => {
      // Fallback silently if user dismisses share sheet or plugin errors.
    });
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
