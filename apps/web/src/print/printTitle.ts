// SPDX-License-Identifier: Apache-2.0
/**
 * Filename and `document.title` helpers for browser "Save as PDF" printing and
 * CSV exports. Browsers use `document.title` as the default PDF filename when
 * printing, so setting it around `window.print()` gives every invoice, receipt,
 * challan, credit note, Z-report, and label sheet a clean, descriptive name.
 */
import type { BillDetail, CreditNote, DayEndClosure } from "@mytowncart-billing/storage";
import type { PrintJob } from "../store/appStore";

const HONORIFICS = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "prof",
  "sri",
  "shri",
  "smt",
  "thiru",
  "m/s",
]);

/**
 * Strip path separators and filesystem-unsafe characters while preserving
 * Unicode letters and digits (e.g. Tamil/Hindi names).
 */
export function sanitizeFileName(name: string, fallback = "document", maxLen = 80): string {
  const cleaned = name
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, maxLen)
    .replace(/[-.]+$/g, "");
  return cleaned || fallback;
}

/** Local `YYYY-MM-DD` date string (avoids UTC off-by-one drift in IST). */
export function localIsoDate(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function customerToken(name?: string | null): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  let pick = words[0]!;
  if (words.length > 1) {
    const normalized = pick.toLowerCase().replace(/\.+$/g, "");
    if (HONORIFICS.has(normalized)) {
      pick = words[1]!;
    }
  }
  return pick.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, "");
}

export function printJobTitle(args: {
  printJob: PrintJob;
  bill?: BillDetail | null;
  creditNote?: CreditNote | null;
  zReportData?: DayEndClosure | null;
  customerName?: string | null;
  now?: Date;
}): string {
  const { printJob, bill, creditNote, zReportData, customerName, now } = args;
  const who = customerToken(customerName ?? bill?.customerName ?? printJob.payment?.customerName);

  if (zReportData) {
    return sanitizeFileName(`Z-Report-${zReportData.closureDate}`, "Z-Report");
  }
  if (printJob.payment) {
    return sanitizeFileName(
      ["Payment-Receipt", printJob.payment.number, who].filter(Boolean).join("-"),
      "Payment-Receipt",
    );
  }
  if (creditNote) {
    return sanitizeFileName(
      ["Credit-Note", creditNote.number, who].filter(Boolean).join("-"),
      "Credit-Note",
    );
  }

  const num = bill?.number?.trim();
  const isDraft = !num || num.toUpperCase() === "PROFORMA" || num.toUpperCase() === "DRAFT";
  switch (printJob.variant) {
    case "invoice-a4":
      return sanitizeFileName(["Invoice", num, who].filter(Boolean).join("-"), "Invoice");
    case "proforma":
      return sanitizeFileName(
        isDraft
          ? ["Proforma", localIsoDate(now), who].filter(Boolean).join("-")
          : ["Proforma", num, who].filter(Boolean).join("-"),
        "Proforma",
      );
    case "challan":
      return sanitizeFileName(["Challan", num, who].filter(Boolean).join("-"), "Challan");
    case "receipt-58":
    case "receipt-80":
    default:
      return sanitizeFileName(["Receipt", num, who].filter(Boolean).join("-"), "Receipt");
  }
}

/**
 * Temporarily swap `document.title` for a `window.print()` call and restore it
 * on `afterprint` (with a fallback timeout in case `afterprint` doesn't fire).
 */
export function printWithTitle(title: string): void {
  const clean = sanitizeFileName(title, "MyTownCart-Billing");
  const prevTitle = document.title;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    if (document.title === clean) document.title = prevTitle;
  };
  document.title = clean;
  window.addEventListener("afterprint", restore, { once: true });
  setTimeout(restore, 60_000);
  window.print();
}
