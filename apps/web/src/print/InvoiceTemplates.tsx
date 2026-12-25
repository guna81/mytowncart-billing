// SPDX-License-Identifier: Apache-2.0
/**
 * The two A4 invoice layouts, "grid" (ruled GST bill) and "modern". Proforma
 * invoices use the same two with a different title.
 */
import { amountInWords, formatPaise } from "@mytowncart-billing/core";
import type { BillDetail } from "@mytowncart-billing/storage";
import { t } from "../i18n";
import { formatDateTime } from "../lib/formatDate";
import { paymentModeLabel } from "../lib/labels";
import type { BillView } from "./billView";
import {
  BankBlock, itemDetails, percent, qtyText, rupees, ShopHeader, SignBlock, TermsBlock, UpiBlock,
  type Shop, type Toggles,
} from "./parts";

export interface InvoiceDocProps {
  bill: BillDetail;
  view: BillView;
  shop: Shop;
  on: Toggles;
  template: string;
  proforma?: boolean;
}

export function invoiceTitle(view: BillView, proforma?: boolean): string {
  if (proforma) return t("doc.proforma");
  return view.gst ? t("print.invoice") : t("print.bill_of_supply");
}

export function InvoiceDoc({ bill, view, shop, on, template, proforma }: InvoiceDocProps) {
  const modern = template === "modern";
  const cell = modern ? "border-b border-slate-100 px-2 py-1.5" : "border border-gray-800 px-1.5 py-1";
  const head = modern ? `${cell} bg-slate-100 text-[10px] uppercase` : `${cell} bg-gray-100`;
  const box = modern ? "rounded-xl border border-slate-200 p-3" : "border border-gray-800 p-2";
  const showTax = view.gst && on.taxBreakdown;
  const taxHeads = view.interState ? (["IGST"] as const) : ([t("print.cgst"), t("print.sgst")] as const);
  const taxOf = (row: { cgstPaise: number; sgstPaise: number; igstPaise: number }) =>
    view.interState ? [row.igstPaise] : [row.cgstPaise, row.sgstPaise];
  // Money already received and still owed. A proforma has neither.
  const paidPaise = view.totalPaise - view.creditPaise;

  const total = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-4 px-2 py-0.5 ${strong ? "text-sm font-bold" : ""}`}>
      <span>{label}</span>
      <span className="font-mono tabular-nums">{value}</span>
    </div>
  );

  return (
    <div className="space-y-3 text-xs text-gray-900" data-testid={`invoice-template-${modern ? "modern" : "grid"}`}>
      {on.copyLabel && !proforma ? <p className="text-right text-[10px] uppercase">{t("doc.original_copy")}</p> : null}
      <div className={`flex items-start justify-between gap-6 ${modern ? "rounded-xl bg-slate-900 px-6 py-5 text-white" : box}`}>
        <ShopHeader shop={shop} on={on} />
        <div className="text-right">
          <h2 className="text-lg font-bold uppercase">{invoiceTitle(view, proforma)}</h2>
          <p className="font-mono font-bold">{bill.number}</p>
          <p>{formatDateTime(bill.createdAt)}</p>
          {!proforma ? <p>{t("bill.fy", { fy: bill.fy })}</p> : null}
          {bill.status === "void" ? <p className="font-bold text-red-600">{t("print.void_copy")}</p> : null}
        </div>
      </div>

      {view.composition ? <p className="text-center font-semibold">{t("doc.composition_declaration")}</p> : null}

      {view.buyer || view.snapshot.fields?.length ? (
        <div className="grid grid-cols-2 gap-3">
          <div className={box}>
            {view.buyer ? (
              <>
                <p className="text-[10px] font-bold uppercase text-gray-500">{t("print.buyer")}</p>
                <p className="font-semibold">{view.buyer.name}</p>
                {view.buyer.phone ? <p>{view.buyer.phone}</p> : null}
                {view.buyer.address ? <p className="whitespace-pre-line">{view.buyer.address}</p> : null}
                {view.buyer.gstin ? <p>GSTIN {view.buyer.gstin}</p> : null}
              </>
            ) : null}
          </div>
          <div className={box}>
            {view.gst && view.placeOfSupply ? <p>{t("doc.place_of_supply")}: {view.placeOfSupply}</p> : null}
            {view.snapshot.fields?.map((f) => <p key={f.label}>{f.label}: {f.value}</p>)}
            {on.cashier && view.snapshot.cashier ? <p>{t("doc.billed_by")}: {view.snapshot.cashier}</p> : null}
          </div>
        </div>
      ) : null}

      <table className="w-full border-collapse">
        <thead>
          <tr className="text-left">
            <th className={head}>#</th>
            <th className={head}>{t("print.item")}</th>
            <th className={`${head} text-right`}>{t("common.qty")}</th>
            <th className={`${head} text-right`}>{t("print.rate")}</th>
            {showTax ? <th className={`${head} text-right`}>{t("print.taxable_value")}</th> : null}
            {showTax ? taxHeads.map((h) => <th key={h} className={`${head} text-right`}>{h}</th>) : null}
            <th className={`${head} text-right`}>{t("common.total")}</th>
          </tr>
        </thead>
        <tbody>
          {view.lines.map((line, i) => (
            <tr key={i}>
              <td className={cell}>{i + 1}</td>
              <td className={cell}>
                <span className="font-semibold">{line.name}</span>
                {itemDetails(line, on).length ? (
                  <span className="block text-[10px] text-gray-600">{itemDetails(line, on).join(" · ")}</span>
                ) : null}
              </td>
              <td className={`${cell} text-right`}>{qtyText(line, on)}</td>
              <td className={`${cell} text-right font-mono`}>{formatPaise(line.ratePaise)}</td>
              {showTax ? <td className={`${cell} text-right font-mono`}>{formatPaise(line.taxablePaise)}</td> : null}
              {showTax
                ? taxOf(line).map((v, n) => (
                    <td key={n} className={`${cell} text-right font-mono`}>
                      {formatPaise(v)}
                      <span className="block text-[9px] text-gray-500">{percent(line.taxRateBp / taxHeads.length)}</span>
                    </td>
                  ))
                : null}
              <td className={`${cell} text-right font-mono font-semibold`}>{formatPaise(line.totalPaise)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="grid grid-cols-[1fr_270px] items-start gap-4">
        <div className="space-y-2">
          {on.amountInWords ? (
            <p><span className="font-semibold">{t("print.amount_in_words")}:</span> <em>{amountInWords(view.totalPaise)}</em></p>
          ) : null}
          {showTax && view.taxRows.length ? (
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <th className={`${head} text-left`}>{t("print.tax_summary")}</th>
                  <th className={`${head} text-right`}>{t("print.taxable_value")}</th>
                  {taxHeads.map((h) => <th key={h} className={`${head} text-right`}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {view.taxRows.map((row) => (
                  <tr key={row.taxRateBp} className="font-mono">
                    <td className={cell}>{percent(row.taxRateBp)}</td>
                    <td className={`${cell} text-right`}>{formatPaise(row.taxablePaise)}</td>
                    {taxOf(row).map((v, n) => <td key={n} className={`${cell} text-right`}>{formatPaise(v)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {!proforma && bill.payments.length ? (
            <p>{t("bill.payments")}: {bill.payments.map((p) => `${paymentModeLabel(p.mode)} ${rupees(p.amountPaise)}`).join(" · ")}</p>
          ) : null}
          <BankBlock shop={shop} on={on} />
          {bill.status !== "void" ? (
            <div className="w-fit">
              <UpiBlock shop={shop} on={on} amountPaise={proforma ? view.totalPaise : view.creditPaise} note={bill.number} />
            </div>
          ) : null}
        </div>

        <div className={modern ? "overflow-hidden rounded-xl border border-slate-200 py-2" : "border border-gray-800 py-1"}>
          {showTax ? total(t("print.taxable_value"), rupees(view.taxablePaise)) : null}
          {showTax ? taxHeads.map((h, n) => <div key={h}>{total(h, rupees(taxOf(view)[n]!))}</div>) : null}
          {view.roundOffPaise !== 0 ? total(t("pos.round_off"), rupees(view.roundOffPaise)) : null}
          {total(t("pos.total"), rupees(view.totalPaise), true)}
          {on.discount && view.discountPaise > 0 ? total(t("doc.discount_included"), rupees(view.discountPaise)) : null}
          {on.mrp && view.savingsPaise > 0 ? total(t("doc.you_save"), rupees(view.savingsPaise)) : null}
          {on.changeBalance && !proforma && view.creditPaise > 0 ? (
            <>
              {total(t("doc.received"), rupees(paidPaise))}
              {total(t("doc.balance_due"), rupees(view.creditPaise))}
              {view.previousBalancePaise > 0 ? total(t("doc.previous_balance"), rupees(view.previousBalancePaise)) : null}
              {view.previousBalancePaise > 0
                ? total(t("doc.total_balance"), rupees(view.previousBalancePaise + view.creditPaise), true)
                : null}
            </>
          ) : null}
          {on.changeBalance && !proforma && view.changePaise > 0 ? (
            <>
              {total(t("doc.received"), rupees(view.tenderedPaise))}
              {total(t("pos.change_due"), rupees(view.changePaise))}
            </>
          ) : null}
        </div>
      </div>

      <TermsBlock shop={shop} on={on} />
      {on.thankYou && !proforma ? <p className="text-center">{shop.profile?.receiptFooter || t("print.thank_you")}</p> : null}
      {on.signature || on.seal ? <SignBlock shop={shop} on={on} buyer={!modern} /> : null}
    </div>
  );
}
