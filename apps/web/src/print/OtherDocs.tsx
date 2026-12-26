// SPDX-License-Identifier: Apache-2.0
/** Credit note, delivery challan and payment receipt, two layouts each. */
import { amountInWords, formatPaise, formatQty, splitGst } from "@mytowncart-billing/core";
import type { BillDetail, CreditNote } from "@mytowncart-billing/storage";
import { t } from "../i18n";
import { formatDate, formatDateTime } from "../lib/formatDate";
import { paymentModeLabel } from "../lib/labels";
import type { BillView } from "./billView";
import { itemDetails, qtyText, rupees, ShopHeader, SignBlock, TermsBlock, type Shop, type Toggles } from "./parts";

export function CreditNoteDoc({ creditNote, bill, view, shop, on, template }: {
  creditNote: CreditNote; bill: BillDetail | null; view: BillView | null; shop: Shop; on: Toggles; template: string;
}) {
  const detailed = template === "detailed";
  const interState = view?.interState ?? false;
  const showTax = on.taxBreakdown && creditNote.taxPaise > 0;
  const lineTax = creditNote.lines.map((l) => (interState ? { cgstPaise: 0, sgstPaise: 0 } : splitGst(l.taxPaise)));
  const cgst = lineTax.reduce((s, l) => s + l.cgstPaise, 0);
  const sgst = lineTax.reduce((s, l) => s + l.sgstPaise, 0);
  const cell = detailed ? "border border-gray-800 px-1.5 py-1" : "py-1";

  return (
    <div className={`text-xs ${detailed ? "" : "mx-auto max-w-lg font-mono leading-tight"}`} data-testid="credit-note-doc">
      <ShopHeader shop={shop} on={on} center={!detailed} />
      <p className="my-2 border-y border-gray-400 py-1 text-center text-sm font-bold uppercase">{t("print.credit_note")}</p>
      <p>{creditNote.number} · {formatDate(creditNote.createdAt)}</p>
      {bill ? <p>{t("doc.against_bill", { number: bill.number, date: formatDate(bill.createdAt) })}</p> : null}
      {view?.buyer ? <p>{t("bills.customer")}: {view.buyer.name}{view.buyer.gstin ? ` · GSTIN ${view.buyer.gstin}` : ""}</p> : null}
      <p>{t("doc.reason")}: {creditNote.reason}</p>
      <table className="mt-2 w-full border-collapse text-left">
        <thead>
          <tr>
            <th className={cell}>{t("print.item")}</th>
            <th className={`${cell} text-right`}>{t("common.qty")}</th>
            {detailed && showTax ? <th className={`${cell} text-right`}>{t("print.taxable_value")}</th> : null}
            {detailed && showTax ? <th className={`${cell} text-right`}>{t("pos.tax")}</th> : null}
            <th className={`${cell} text-right`}>{t("common.total")}</th>
          </tr>
        </thead>
        <tbody>
          {creditNote.lines.map((l) => (
            <tr key={l.id}>
              <td className={cell}>{l.nameSnapshot}{on.hsn && l.hsnCode ? ` (HSN ${l.hsnCode})` : ""}</td>
              <td className={`${cell} text-right`}>{formatQty(l.qtyMilli)}</td>
              {detailed && showTax ? <td className={`${cell} text-right`}>{formatPaise(l.totalPaise - l.taxPaise)}</td> : null}
              {detailed && showTax ? <td className={`${cell} text-right`}>{formatPaise(l.taxPaise)}</td> : null}
              <td className={`${cell} text-right`}>{formatPaise(l.totalPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 text-right">
        {showTax ? <p>{t("print.taxable_value")}: {rupees(creditNote.subtotalPaise)}</p> : null}
        {showTax && interState ? <p>IGST: {rupees(creditNote.taxPaise)}</p> : null}
        {showTax && !interState ? <p>{t("print.cgst")}: {rupees(cgst)} · {t("print.sgst")}: {rupees(sgst)}</p> : null}
        <p className="text-sm font-bold">{t("doc.total_credit")}: {rupees(creditNote.totalPaise)}</p>
      </div>
      {on.amountInWords ? <p className="italic">{amountInWords(creditNote.totalPaise)}</p> : null}
      {on.signature || on.seal ? <SignBlock shop={shop} on={on} /> : null}
    </div>
  );
}

export function ChallanDoc({ bill, view, shop, on, template, vehicleNo }: {
  bill: BillDetail; view: BillView; shop: Shop; on: Toggles; template: string; vehicleNo?: string;
}) {
  const grid = template === "grid";
  const cell = grid ? "border border-gray-800 px-1.5 py-1" : "border-b border-gray-200 py-1";
  const recipient = (on.consignee && view.consignee) ? view.consignee : view.buyer;
  return (
    <div className="space-y-3 text-xs" data-testid="challan-doc">
      <div className="flex items-start justify-between gap-6">
        <ShopHeader shop={shop} on={on} />
        <div className="text-right">
          <h2 className="text-lg font-bold uppercase">{t("doc.challan")}</h2>
          <p className="font-mono">DC-{bill.number}</p>
          <p>{formatDate(bill.createdAt)}</p>
          <p>{t("doc.against_bill", { number: bill.number, date: formatDate(bill.createdAt) })}</p>
          {vehicleNo ? <p>{t("doc.vehicle_no")}: {vehicleNo}</p> : null}
          {on.dispatchDetails && view.dispatch?.dispatchedThrough ? <p>{t("doc.dispatch.dispatchedThrough")}: {view.dispatch.dispatchedThrough}</p> : null}
          {on.dispatchDetails && view.dispatch?.destination ? <p>{t("doc.dispatch.destination")}: {view.dispatch.destination}</p> : null}
        </div>
      </div>
      {recipient ? (
        <div>
          <p className="font-semibold">{t("doc.deliver_to")}: {recipient.name}</p>
          {recipient.address ? <p className="whitespace-pre-line">{recipient.address}</p> : null}
          {recipient.phone ? <p>{recipient.phone}</p> : null}
          {recipient.gstin ? <p>GSTIN {recipient.gstin}</p> : null}
        </div>
      ) : null}
      <table className="w-full border-collapse text-left">
        <thead>
          <tr>
            <th className={cell}>#</th>
            <th className={cell}>{t("print.item")}</th>
            <th className={`${cell} text-right`}>{t("common.qty")}</th>
            {on.prices ? <th className={`${cell} text-right`}>{t("common.total")}</th> : null}
          </tr>
        </thead>
        <tbody>
          {view.lines.map((line, i) => (
            <tr key={i}>
              <td className={cell}>{i + 1}</td>
              <td className={cell}>
                {line.name}
                {on.lineNote && line.note ? (
                  <span className="block whitespace-pre-line text-[10px] italic text-gray-700">{line.note}</span>
                ) : null}
                <span className="block text-[10px] text-gray-600">{itemDetails(line, on).join(" · ")}</span>
              </td>
              <td className={`${cell} text-right`}>{qtyText(line, on)}</td>
              {on.prices ? <td className={`${cell} text-right`}>{formatPaise(line.totalPaise)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
      {on.prices ? <p className="text-right font-bold">{t("pos.total")}: {rupees(view.totalPaise)}</p> : null}
      <TermsBlock shop={shop} on={on} />
      <SignBlock shop={shop} on={on} buyer />
    </div>
  );
}

export interface PaymentSlip {
  number: string;
  customerName: string;
  amountPaise: number;
  mode: string;
  date: string;
  balancePaise: number;
  notes?: string;
}

export function PaymentReceiptDoc({ payment, shop, on, template }: { payment: PaymentSlip; shop: Shop; on: Toggles; template: string }) {
  const page = template === "page";
  return (
    <div className={page ? "space-y-3 text-sm" : "space-y-1 font-mono text-xs"} data-testid="payment-receipt-doc">
      <ShopHeader shop={shop} on={on} center={!page} />
      <p className="border-y border-gray-400 py-1 text-center font-bold uppercase">{t("doc.payment_receipt")}</p>
      <p>{payment.number} · {formatDateTime(payment.date)}</p>
      <p>{t("doc.received_from")}: {payment.customerName}</p>
      <p className="text-base font-bold">{rupees(payment.amountPaise)} · {payment.mode === "bank" ? t("doc.bank") : paymentModeLabel(payment.mode as "cash")}</p>
      {on.amountInWords ? <p className="italic">{amountInWords(payment.amountPaise)}</p> : null}
      {payment.notes ? <p>{payment.notes}</p> : null}
      <p>{t("doc.balance_due")}: {rupees(payment.balancePaise)}</p>
      {on.thankYou ? <p className="text-center">{t("print.thank_you")}</p> : null}
      {page && (on.signature || on.seal) ? <SignBlock shop={shop} on={on} /> : null}
    </div>
  );
}
