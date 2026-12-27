// SPDX-License-Identifier: Apache-2.0
/**
 * Receipt/invoice printing (roadmap §8.9): browser print of a 58/80 mm
 * receipt template or an A4 invoice. The document is rendered into
 * `.print-area`; while a print job is active the app shell hides (see
 * styles.css) and `window.print()` opens the system dialog.
 */
import { useCallback, useEffect, useState } from "react";

import { effectiveToggles, formatPaise, type DocType } from "@mytowncart-billing/core";
import type { BillDetail, CreditNote, Customer, DayEndClosure, ShopProfile } from "@mytowncart-billing/storage";
import { t } from "../i18n";
import { printBluetoothEscPos, printNativeWebView } from "../lib/android/bridge";
import { loadBluetoothPrinterPrefs } from "../lib/android/printerPrefs";
import { formatTime } from "../lib/formatDate";
import { isAndroidApp } from "../lib/hosted/mode";
import { getRepository } from "../lib/repository";
import { useAppStore } from "../store/appStore";
import { buildBillView } from "./billView";
import {
  formatPaymentReceiptEscPos,
  formatReceiptEscPos,
  formatZReportEscPos,
} from "./escpos";
import { InvoiceDoc } from "./InvoiceTemplates";
import { ChallanDoc, CreditNoteDoc, PaymentReceiptDoc } from "./OtherDocs";
import type { Shop } from "./parts";
import { printJobTitle } from "./printTitle";
import { ReceiptDoc } from "./ReceiptDoc";

function ZReportDoc({
  data,
  profile,
}: {
  data: DayEndClosure;
  profile: ShopProfile | null;
}) {
  return (
    <div className="font-mono text-xs leading-tight max-w-[80mm] mx-auto" data-testid="z-report-doc">
      <p className="text-center font-bold text-sm">{profile?.name ?? "Store"}</p>
      {profile?.address ? <p className="text-center">{profile.address}</p> : null}
      {profile?.phone ? <p className="text-center">{profile.phone}</p> : null}
      {profile?.gstin ? <p className="text-center">GSTIN {profile.gstin}</p> : null}
      <hr className="border-dashed my-2" />
      <div className="text-center font-bold text-sm uppercase tracking-wider bg-gray-100 py-1">
        DAY-END CLOSING (Z-REPORT)
      </div>
      <div className="my-2 space-y-1">
        <div className="flex justify-between">
          <span>Date:</span>
          <span>{data.closureDate}</span>
        </div>
        <div className="flex justify-between">
          <span>Closed At:</span>
          <span>{formatTime(data.createdAt)}</span>
        </div>
        {data.userName && (
          <div className="flex justify-between">
            <span>Cashier:</span>
            <span>{data.userName}</span>
          </div>
        )}
      </div>
      <hr className="border-dashed my-2" />
      <div className="space-y-1">
        <div className="flex justify-between">
          <span>Total Invoices:</span>
          <span className="font-bold">{data.totalBillsCount}</span>
        </div>
        <div className="flex justify-between">
          <span>Total Sales:</span>
          <span className="font-bold">₹{formatPaise(data.totalSalesPaise)}</span>
        </div>
      </div>
      <hr className="border-dashed my-2" />
      <div className="space-y-1">
        <p className="font-bold uppercase text-[10px] text-gray-500">CASH DRAWER RECONCILIATION</p>
        <div className="flex justify-between">
          <span>(+) Opening Cash:</span>
          <span>₹{formatPaise(data.openingCashPaise)}</span>
        </div>
        <div className="flex justify-between">
          <span>(+) Cash Sales:</span>
          <span>₹{formatPaise(data.cashSalesPaise)}</span>
        </div>
        <div className="flex justify-between">
          <span>(+) Credit Received:</span>
          <span>₹{formatPaise(data.creditReceivedPaise)}</span>
        </div>
        <div className="flex justify-between text-red-600">
          <span>(-) Cash Refunds:</span>
          <span>₹{formatPaise(data.cashRefundsPaise)}</span>
        </div>
        <div className="flex justify-between font-bold border-t border-dashed pt-1">
          <span>Expected Drawer Cash:</span>
          <span>₹{formatPaise(data.expectedCashPaise)}</span>
        </div>
        <div className="flex justify-between font-bold">
          <span>Actual Counted Cash:</span>
          <span>₹{formatPaise(data.actualCashPaise)}</span>
        </div>
        <div
          className={`flex justify-between font-bold text-sm border-t border-b border-dashed py-1 ${
            data.variancePaise === 0 ? "text-green-700" : "text-red-700"
          }`}
        >
          <span>Variance:</span>
          <span>{data.variancePaise >= 0 ? "+" : ""}₹{formatPaise(data.variancePaise)}</span>
        </div>
      </div>
      {data.notes && (
        <div className="mt-2 text-gray-600 text-[11px]">
          Notes: {data.notes}
        </div>
      )}
      <hr className="border-dashed my-2" />
      <p className="text-center text-[10px] text-gray-500">END OF Z-REPORT</p>
    </div>
  );
}

export function PrintView() {
  const printJob = useAppStore((s) => s.printJob);
  const clearPrintJob = useAppStore((s) => s.clearPrintJob);
  const profile = useAppStore((s) => s.profile);
  const shopLogo = useAppStore((s) => s.shopLogo);
  const shopSignature = useAppStore((s) => s.shopSignature);
  const shopSeal = useAppStore((s) => s.shopSeal);
  const settings = useAppStore((s) => s.docSettings);
  const [bill, setBill] = useState<BillDetail | null>(null);
  const [creditNote, setCreditNote] = useState<CreditNote | null>(null);
  const [zReportData, setZReportData] = useState<DayEndClosure | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [showing, setShowing] = useState(false);
  const [btError, setBtError] = useState<string | null>(null);

  // Load the bill or credit note or z-report and mark the body as printing.
  useEffect(() => {
    if (!printJob) {
      setBill(null);
      setCreditNote(null);
      setZReportData(null);
      setCustomer(null);
      setShowing(false);
      document.body.classList.remove("printing");
      return;
    }
    let cancelled = false;
    void (async () => {
      const repo = getRepository();

      if (printJob.variant === "z-report" && printJob.dayEndData) {
        setZReportData(printJob.dayEndData);
        setShowing(true);
        document.body.classList.add("printing");
        return;
      }

      if (printJob.payment) {
        setShowing(true);
        document.body.classList.add("printing");
        return;
      }

      // A credit note also loads its bill: it has to quote the original.
      let billId = printJob.billId;
      if (printJob.creditNoteId) {
        const cn = await repo.getCreditNote(printJob.creditNoteId);
        if (cancelled || !cn) return;
        setCreditNote(cn);
        billId = cn.billId;
      }

      const detail = printJob.draft ?? (billId ? await repo.getBill(billId) : null);
      if (cancelled || !detail) return;
      let found: Customer | null = null;
      if (detail.customerId) {
        found = (await repo.listCustomers()).find((c) => c.id === detail.customerId) ?? null;
      }
      if (cancelled) return;
      setCustomer(found);
      setBill(detail);
      setShowing(true);
      document.body.classList.add("printing");
    })();

    return () => {
      cancelled = true;
    };
  }, [printJob]);

  /**
   * Hides the document after `afterprint`. It clears the job too, but only
   * after paint: `afterprint` can arrive before React commits the render that
   * shows the document, and dropping the job first would skip printing.
   */
  const close = useCallback(() => {
    setShowing(false);
    setBtError(null);
    document.body.classList.remove("printing");
    setTimeout(() => clearPrintJob(), 0);
  }, [clearPrintJob]);

  useEffect(() => {
    if (!showing || !printJob) return;
    const prevTitle = document.title;
    const jobTitle = printJobTitle({
      printJob,
      bill,
      creditNote,
      zReportData,
      customerName: customer?.name,
    });
    const restoreTitle = () => {
      if (document.title === jobTitle) document.title = prevTitle;
    };

    if (isAndroidApp()) {
      let cancelled = false;
      const timer = setTimeout(() => {
        void (async () => {
          const shop: Shop = { profile, settings, logo: shopLogo, signature: shopSignature, seal: shopSeal };
          const view = bill ? buildBillView(bill, profile, customer) : null;
          const gstInvoice = view?.gst ?? Boolean(profile?.gstEnabled);
          const type: DocType = printJob.payment
            ? "paymentReceipt"
            : creditNote
              ? "creditNote"
              : printJob.variant === "invoice-a4"
                ? "invoice"
                : printJob.variant === "proforma"
                  ? "proforma"
                  : printJob.variant === "challan"
                    ? "challan"
                    : "receipt";
          const on = effectiveToggles(settings, type, gstInvoice);
          const bt = loadBluetoothPrinterPrefs();
          const isThermalEligible =
            Boolean(zReportData) || Boolean(printJob.payment) || (type === "receipt" && Boolean(bill && view));

          if (bt && isThermalEligible) {
            try {
              const bytes = zReportData
                ? formatZReportEscPos(zReportData, profile, bt.paperWidthMm)
                : printJob.payment
                  ? formatPaymentReceiptEscPos(printJob.payment, shop, bt.paperWidthMm)
                  : formatReceiptEscPos(bill!, view!, shop, on, bt.paperWidthMm);
              await printBluetoothEscPos(bt.address, bytes);
              if (!cancelled) close();
              return;
            } catch (err) {
              if (!cancelled) {
                setBtError(err instanceof Error ? err.message : String(err));
              }
              return;
            }
          }

          document.title = jobTitle;
          try {
            await printNativeWebView(jobTitle);
          } finally {
            restoreTitle();
            if (!cancelled) close();
          }
        })();
      }, 120);
      return () => {
        cancelled = true;
        clearTimeout(timer);
        restoreTitle();
      };
    }

    const onAfterPrint = () => {
      restoreTitle();
      close();
    };
    const timer = setTimeout(() => {
      document.title = jobTitle;
      if (import.meta.env.DEV) console.info("[dev] window.print() called");
      window.print();
    }, 100);
    window.addEventListener("afterprint", onAfterPrint);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("afterprint", onAfterPrint);
      restoreTitle();
    };
  }, [showing, printJob, bill, creditNote, zReportData, customer, profile, settings, shopLogo, shopSignature, shopSeal, close]);

  if (!showing || !printJob) return null;
  if (!bill && !creditNote && !zReportData && !printJob.payment) return null;

  const shop: Shop = { profile, settings, logo: shopLogo, signature: shopSignature, seal: shopSeal };
  const view = bill ? buildBillView(bill, profile, customer) : null;
  const gstInvoice = view?.gst ?? Boolean(profile?.gstEnabled);
  const type: DocType = printJob.payment
    ? "paymentReceipt"
    : creditNote
      ? "creditNote"
      : printJob.variant === "invoice-a4"
        ? "invoice"
        : printJob.variant === "proforma"
          ? "proforma"
          : printJob.variant === "challan"
            ? "challan"
            : "receipt";
  const on = effectiveToggles(settings, type, gstInvoice);
  const template = (type === "invoice" && printJob.invoiceTemplate) || settings.docs[type].template;
  const thermal = `receipt-${settings.paperWidth}`;
  const paper = zReportData
    ? "z-report"
    : type === "receipt" || template === "slip" || template === "simple" && type === "creditNote"
      ? thermal
      : "a4-invoice";

  return (
    <div className={`print-area ${paper} mx-auto bg-white p-4`} data-testid="print-view">
      <div className="print:hidden mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="print-close"
          className="rounded border px-3 py-1 text-sm"
          onClick={close}
        >
          {t("print.close")}
        </button>
        {btError ? (
          <div className="w-full rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800 space-y-2">
            <p>{t("android.printer.print_error", { message: btError })}</p>
            <button
              type="button"
              className="rounded bg-white border border-red-300 px-2.5 py-1 font-semibold text-red-800"
              onClick={() => {
                setBtError(null);
                const jobTitle = printJobTitle({
                  printJob,
                  bill,
                  creditNote,
                  zReportData,
                  customerName: customer?.name,
                });
                void printNativeWebView(jobTitle).finally(() => close());
              }}
            >
              {t("android.printer.fallback_system")}
            </button>
          </div>
        ) : null}
      </div>
      {zReportData ? (
        <ZReportDoc data={zReportData} profile={profile} />
      ) : printJob.payment ? (
        <PaymentReceiptDoc payment={printJob.payment} shop={shop} on={on} template={template} />
      ) : creditNote ? (
        <CreditNoteDoc creditNote={creditNote} bill={bill} view={view} shop={shop} on={on} template={template} />
      ) : !bill || !view ? null : type === "receipt" ? (
        <ReceiptDoc bill={bill} view={view} shop={shop} on={on} template={template} />
      ) : type === "challan" ? (
        <ChallanDoc bill={bill} view={view} shop={shop} on={on} template={template} vehicleNo={printJob.vehicleNo} />
      ) : (
        <InvoiceDoc bill={bill} view={view} shop={shop} on={on} template={template} proforma={type === "proforma"} />
      )}
    </div>
  );
}
