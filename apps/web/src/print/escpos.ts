// SPDX-License-Identifier: Apache-2.0
/**
 * Pure TypeScript ESC/POS receipt encoder for 58mm (32-col) and 80mm (48-col)
 * Bluetooth Classic SPP thermal printers.
 *
 * Uses ASCII-safe "Rs." instead of UTF-8 "₹" because many Indian 58mm/80mm
 * thermal printers default to CP437/PC850 and render multi-byte UTF-8 glyphs
 * as garbled characters.
 */
import { formatPaise } from "@mytowncart-billing/core";
import type { BillDetail, DayEndClosure, ShopProfile } from "@mytowncart-billing/storage";
import { formatDateTime, formatTime } from "../lib/formatDate";
import { paymentModeLabel } from "../lib/labels";
import type { BillView } from "./billView";
import type { PaymentSlip } from "./OtherDocs";
import { percent, type Shop, type Toggles } from "./parts";

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export type ThermalWidthMm = 58 | 80;

export function columnsForWidth(widthMm: ThermalWidthMm): number {
  return widthMm === 80 ? 48 : 32;
}

/** Normalize text to printable 7-bit ASCII for universal ESC/POS compatibility. */
export function sanitizeEscPosText(input: string): string {
  return input
    .replace(/₹/g, "Rs.")
    .replace(/[–—]/g, "-")
    .replace(/[•·]/g, "*")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function rs(paise: number): string {
  const neg = paise < 0 ? "-" : "";
  return `${neg}Rs.${formatPaise(Math.abs(paise))}`;
}

export function wrapLine(text: string, width: number): string[] {
  const clean = sanitizeEscPosText(text);
  if (!clean) return [];
  if (clean.length <= width) return [clean];
  const out: string[] = [];
  let rest = clean;
  while (rest.length > width) {
    let breakAt = rest.lastIndexOf(" ", width);
    if (breakAt <= 0) breakAt = width;
    out.push(rest.slice(0, breakAt).trimEnd());
    rest = rest.slice(breakAt).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

export class EscPosBuilder {
  private readonly chunks: number[] = [];
  readonly cols: number;

  constructor(widthMm: ThermalWidthMm = 58) {
    this.cols = columnsForWidth(widthMm);
    // ESC @ — Initialize printer
    this.raw(ESC, 0x40);
  }

  raw(...bytes: number[]): this {
    for (const b of bytes) this.chunks.push(b & 0xff);
    return this;
  }

  align(mode: "left" | "center" | "right"): this {
    const n = mode === "center" ? 1 : mode === "right" ? 2 : 0;
    return this.raw(ESC, 0x61, n);
  }

  bold(on: boolean): this {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }

  doubleHeight(on: boolean): this {
    // GS ! n — bit 0 = double height (0x01), 0x00 = normal
    return this.raw(GS, 0x21, on ? 0x01 : 0x00);
  }

  private writeAsciiLine(ascii: string): this {
    for (let i = 0; i < ascii.length; i++) {
      this.chunks.push(ascii.charCodeAt(i));
    }
    return this.raw(LF);
  }

  line(text = ""): this {
    return this.writeAsciiLine(sanitizeEscPosText(text));
  }

  wrapped(text: string): this {
    for (const l of wrapLine(text, this.cols)) {
      this.writeAsciiLine(l);
    }
    return this;
  }

  rule(char = "-"): this {
    return this.writeAsciiLine(char.repeat(this.cols));
  }

  row(left: string, right: string): this {
    const l = sanitizeEscPosText(left);
    const r = sanitizeEscPosText(right);
    if (l.length + r.length + 1 <= this.cols) {
      const gap = this.cols - l.length - r.length;
      return this.writeAsciiLine(`${l}${" ".repeat(gap)}${r}`);
    }
    const maxLeft = Math.max(1, this.cols - r.length - 1);
    const wrappedLeft = wrapLine(l, maxLeft);
    for (let i = 0; i < wrappedLeft.length - 1; i++) {
      this.writeAsciiLine(wrappedLeft[i]!);
    }
    const last = wrappedLeft[wrappedLeft.length - 1] ?? "";
    const gap = Math.max(1, this.cols - last.length - r.length);
    return this.writeAsciiLine(`${last}${" ".repeat(gap)}${r}`);
  }

  feed(lines = 3): this {
    return this.raw(ESC, 0x64, Math.max(0, Math.min(255, lines)));
  }

  cut(): this {
    // GS V 66 0 — Feed and partial cut (widely supported; ignored on tear-bar printers)
    return this.raw(GS, 0x56, 0x42, 0x00);
  }

  build(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

export function formatReceiptEscPos(
  bill: BillDetail,
  view: BillView,
  shop: Shop,
  on: Toggles,
  widthMm: ThermalWidthMm = 58,
): Uint8Array {
  const b = new EscPosBuilder(widthMm);
  const profile = shop.profile;

  b.align("center").bold(true).doubleHeight(true);
  b.wrapped(profile?.name || "MyTownCart Store");
  b.doubleHeight(false).bold(false);
  if (profile?.address) b.wrapped(profile.address);
  if (profile?.phone) b.line(`Ph: ${profile.phone}`);
  if (profile?.gstin) b.line(`GSTIN: ${profile.gstin}`);

  b.align("left").rule("-");
  if (widthMm >= 80) {
    b.row(`Bill: ${bill.number}`, formatDateTime(bill.createdAt));
  } else {
    b.line(`Bill: ${bill.number}`);
    b.line(`Date: ${formatDateTime(bill.createdAt)}`);
  }
  if (bill.status === "void") b.bold(true).line("*** VOID COPY ***").bold(false);
  if (view.buyer?.name) {
    b.wrapped(`Customer: ${view.buyer.name}${view.buyer.phone ? ` (${view.buyer.phone})` : ""}`);
    if (view.buyer.gstin) b.line(`Buyer GSTIN: ${view.buyer.gstin}`);
  }
  if (on.cashier && view.snapshot.cashier) {
    b.line(`Billed by: ${view.snapshot.cashier}`);
  }
  b.rule("-");

  b.bold(true).row("Item", "Amount").bold(false);
  b.rule("-");

  for (const item of view.lines) {
    b.wrapped(item.name);
    const qtyLabel = item.unit ? `${item.qty} ${item.unit}` : item.qty;
    const rateLabel = `${qtyLabel} x ${formatPaise(item.ratePaise)}`;
    b.row(`  ${rateLabel}`, formatPaise(item.totalPaise));
    if (on.hsn && item.hsn) b.line(`  HSN: ${item.hsn}`);
    if (on.discount && item.discountPaise > 0) {
      b.row("  Discount", `-${formatPaise(item.discountPaise)}`);
    }
    if (on.batch && item.batch) b.wrapped(`  ${item.batch}`);
    if (on.serial && item.serial) b.wrapped(`  SN: ${item.serial}`);
  }

  b.rule("-");
  if (view.gst && on.taxBreakdown) {
    b.row("Taxable", rs(view.taxablePaise));
    for (const r of view.taxRows.filter((row) => row.taxRateBp > 0)) {
      if (view.interState) {
        b.row(`IGST ${percent(r.taxRateBp)}`, rs(r.igstPaise));
      } else {
        b.row(`CGST ${percent(r.taxRateBp / 2)}`, rs(r.cgstPaise));
        b.row(`SGST ${percent(r.taxRateBp / 2)}`, rs(r.sgstPaise));
      }
    }
  }
  if (view.roundOffPaise !== 0) {
    b.row("Round off", rs(view.roundOffPaise));
  }

  b.rule("=");
  b.bold(true).doubleHeight(true);
  b.row("TOTAL", rs(view.totalPaise));
  b.doubleHeight(false).bold(false);
  b.rule("=");

  if (on.discount && view.discountPaise > 0) {
    b.row("Discount incl.", rs(view.discountPaise));
  }
  for (const p of bill.payments) {
    b.row(paymentModeLabel(p.mode), rs(p.amountPaise));
  }
  if (on.changeBalance && view.changePaise > 0) {
    b.row("Received", rs(view.tenderedPaise));
    b.row("Change", rs(view.changePaise));
  }
  if (on.changeBalance && view.creditPaise > 0) {
    b.bold(true).row("Balance Due", rs(view.previousBalancePaise + view.creditPaise)).bold(false);
  }

  if (profile?.receiptFooter) {
    b.rule("-");
    b.align("center").wrapped(profile.receiptFooter);
  } else if (on.thankYou) {
    b.rule("-");
    b.align("center").line("Thank you!");
  }

  return b.feed(3).cut().build();
}

export function formatZReportEscPos(
  data: DayEndClosure,
  profile: ShopProfile | null,
  widthMm: ThermalWidthMm = 58,
): Uint8Array {
  const b = new EscPosBuilder(widthMm);

  b.align("center").bold(true).doubleHeight(true);
  b.wrapped(profile?.name || "MyTownCart Store");
  b.doubleHeight(false).bold(false);
  if (profile?.gstin) b.line(`GSTIN: ${profile.gstin}`);
  b.rule("-");
  b.bold(true).line("DAY-END CLOSING (Z-REPORT)").bold(false);
  b.align("left").rule("-");

  b.row("Date", data.closureDate);
  b.row("Closed At", formatTime(data.createdAt));
  if (data.userName) b.row("Cashier", data.userName);
  b.rule("-");

  b.row("Total Invoices", String(data.totalBillsCount));
  b.bold(true).row("Total Sales", rs(data.totalSalesPaise)).bold(false);
  b.rule("-");

  b.bold(true).line("CASH DRAWER").bold(false);
  b.row("(+) Opening Cash", rs(data.openingCashPaise));
  b.row("(+) Cash Sales", rs(data.cashSalesPaise));
  b.row("(+) Credit Recd", rs(data.creditReceivedPaise));
  b.row("(-) Cash Refunds", rs(data.cashRefundsPaise));
  b.rule("-");
  b.bold(true);
  b.row("Expected Cash", rs(data.expectedCashPaise));
  b.row("Actual Counted", rs(data.actualCashPaise));
  const sign = data.variancePaise > 0 ? "+" : "";
  b.row("Variance", `${sign}${rs(data.variancePaise)}`);
  b.bold(false);

  if (data.notes) {
    b.rule("-");
    b.wrapped(`Notes: ${data.notes}`);
  }
  b.rule("-");
  b.align("center").line("END OF Z-REPORT");

  return b.feed(3).cut().build();
}

export function formatPaymentReceiptEscPos(
  payment: PaymentSlip,
  shop: Shop,
  widthMm: ThermalWidthMm = 58,
): Uint8Array {
  const b = new EscPosBuilder(widthMm);
  const profile = shop.profile;

  b.align("center").bold(true).doubleHeight(true);
  b.wrapped(profile?.name || "MyTownCart Store");
  b.doubleHeight(false).bold(false);
  if (profile?.phone) b.line(`Ph: ${profile.phone}`);
  b.rule("-");
  b.bold(true).line("PAYMENT RECEIPT").bold(false);
  b.align("left").rule("-");

  b.row("No", payment.number);
  b.row("Date", formatDateTime(payment.date));
  b.wrapped(`Customer: ${payment.customerName}`);
  b.row("Mode", payment.mode === "bank" ? "Bank" : paymentModeLabel(payment.mode as "cash"));
  b.rule("=");
  b.bold(true).doubleHeight(true);
  b.row("RECEIVED", rs(payment.amountPaise));
  b.doubleHeight(false).bold(false);
  b.rule("=");
  b.row("Balance Due", rs(payment.balancePaise));
  if (payment.notes) {
    b.wrapped(`Note: ${payment.notes}`);
  }
  b.rule("-");
  b.align("center").line("Thank you!");

  return b.feed(3).cut().build();
}

export function formatTestPageEscPos(
  shopName = "MyTownCart Billing",
  widthMm: ThermalWidthMm = 58,
): Uint8Array {
  const b = new EscPosBuilder(widthMm);
  b.align("center").bold(true).doubleHeight(true);
  b.wrapped(shopName);
  b.doubleHeight(false).bold(false);
  b.rule("-");
  b.line("Bluetooth Thermal Printer OK");
  b.line(`Paper Width: ${widthMm}mm (${b.cols} cols)`);
  b.rule("-");
  b.align("left");
  b.row("Sample Item x 2", "Rs.100.00");
  b.row("GST (5%)", "Rs.5.00");
  b.rule("=");
  b.bold(true).row("TOTAL", "Rs.105.00").bold(false);
  b.rule("=");
  b.align("center").line("Printer ready for billing!");
  return b.feed(3).cut().build();
}
