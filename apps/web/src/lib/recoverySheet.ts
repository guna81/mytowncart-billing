// SPDX-License-Identifier: Apache-2.0
/**
 * Printable & downloadable Recovery Sheet with QR code for backup recovery keys.
 * Works in both desktop (Tauri) and hosted web builds.
 */
import QRCode from "qrcode";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeKey(key: string): string {
  return key.replace(/[^A-Z0-9 -]/gi, "");
}

export async function printRecoverySheet(key: string, shopName?: string): Promise<void> {
  const safeKey = sanitizeKey(key);
  let qrDataUrl = "";
  try {
    qrDataUrl = await QRCode.toDataURL(safeKey, { width: 180, margin: 1 });
  } catch {
    // Non-fatal: still print the text key even if QR canvas fails
  }

  const w = window.open("", "_blank", "width=680,height=540");
  if (!w) return;

  const safeShop = shopName?.trim() ? escapeHtml(shopName.trim()) : "";
  const created = escapeHtml(new Date().toLocaleString());
  const qrMarkup = qrDataUrl
    ? `<div style="margin:20px 0;text-align:center"><img src="${qrDataUrl}" alt="Recovery key QR code" width="180" height="180" style="border:1px solid #e5e7eb;padding:8px;border-radius:8px" /></div>`
    : "";

  w.document.write(
    `<!doctype html><title>MyTownCart Billing — Recovery Key</title>` +
      `<body style="font-family:system-ui,-apple-system,sans-serif;padding:32px;max-width:560px;margin:0 auto;color:#111827">` +
      `<h2 style="margin:0 0 4px">MyTownCart Billing — Backup Recovery Key</h2>` +
      (safeShop ? `<p style="margin:0 0 8px;font-size:15px;font-weight:600;color:#1d4ed8">${safeShop}</p>` : "") +
      `<p style="margin:0 0 20px;font-size:12px;color:#6b7280">Created: ${created}</p>` +
      `<div style="background:#fffbeb;border:2px solid #f59e0b;border-radius:10px;padding:16px;text-align:center">` +
      `<p style="margin:0;font:bold 22px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:2px;word-break:break-word">${safeKey}</p>` +
      `</div>` +
      qrMarkup +
      `<p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:#374151">` +
      `<strong>Keep this sheet in a safe place</strong> (such as a shop safe or locked drawer). ` +
      `Without this key, encrypted local backups and private cloud backups of this shop <strong>cannot be opened</strong>.</p>` +
      `</body>`,
  );
  w.document.close();
  w.focus();
  w.print();
}

export function downloadRecoverySheet(key: string, shopName?: string): void {
  const safeKey = sanitizeKey(key);
  const lines = [
    "MyTownCart Billing — Backup Recovery Key",
    "========================================",
    ...(shopName?.trim() ? [`Shop: ${shopName.trim()}`] : []),
    `Created: ${new Date().toLocaleString()}`,
    "",
    "Recovery Key:",
    safeKey,
    "",
    "IMPORTANT:",
    "- Keep this file or a printed copy in a safe place separate from this device.",
    "- Without this key, encrypted backups of this shop CANNOT be opened.",
    "- Never share this key publicly.",
    "",
  ];
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "mytowncart-recovery-key.txt";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
