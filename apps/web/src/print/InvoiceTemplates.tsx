// SPDX-License-Identifier: Apache-2.0
/**
 * The three A4 invoice layouts: "grid" (ruled GST bill), "classic" (open
 * horizontal rules), and "modern". Proforma invoices use the same three with a
 * different title.
 */
import { amountInWords, formatPaise } from "@mytowncart-billing/core";
import type { BillDetail } from "@mytowncart-billing/storage";
import { t } from "../i18n";
import { formatDateTime } from "../lib/formatDate";
import { paymentModeLabel } from "../lib/labels";
import type { BillView } from "./billView";
import {
  BankBlock, DeclarationBlock, itemDetails, percent, qtyText, rupees, ShopHeader, SignBlock, TermsBlock, UpiBlock,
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
  const variant = template === "modern" ? "modern" : template === "classic" ? "classic" : "grid";
  const modern = variant === "modern";
  const classic = variant === "classic";
  const grid = variant === "grid";
  const cell = modern
    ? "border-b border-slate-100 px-2 py-1.5"
    : classic
      ? "border-b border-gray-200 px-1.5 py-1.5"
      : "border border-gray-800 px-1.5 py-1";
  const head = modern
    ? `${cell} bg-slate-100 text-[10px] uppercase`
    : classic
      ? "border-b-2 border-gray-800 px-1.5 py-1.5 font-semibold text-gray-700"
      : `${cell} bg-gray-100`;
  const summaryCell = classic ? "border-b border-gray-100 px-2 py-1" : cell;
  const summaryHead = classic ? "border-b border-gray-200 bg-gray-50 px-2 py-1 text-gray-600" : head;
  const box = modern
    ? "rounded-xl border border-slate-200 p-3"
    : classic
      ? "rounded border border-gray-200 bg-gray-50/50 p-3"
      : "border border-gray-800 p-2";
  const showTax = view.gst && on.taxBreakdown;
  const showRateIncl = showTax && on.rateInclTax;
  const taxHeads = view.interState ? (["IGST"] as const) : ([t("print.cgst"), t("print.sgst")] as const);
  const taxOf = (row: { cgstPaise: number; sgstPaise: number; igstPaise: number }) =>
    view.interState ? [row.igstPaise] : [row.cgstPaise, row.sgstPaise];
  // Money already received and still owed. A proforma has neither.
  const paidPaise = view.totalPaise - view.creditPaise;

  const dispatchEntries = on.dispatchDetails && view.dispatch
    ? ([
        ["doc.dispatch.deliveryNote", view.dispatch.deliveryNote],
        ["doc.dispatch.paymentTerms", view.dispatch.paymentTerms],
        ["doc.dispatch.referenceNo", view.dispatch.referenceNo],
        ["doc.dispatch.otherReferences", view.dispatch.otherReferences],
        ["doc.dispatch.dispatchDocNo", view.dispatch.dispatchDocNo],
        ["doc.dispatch.deliveryNoteDate", view.dispatch.deliveryNoteDate],
        ["doc.dispatch.dispatchedThrough", view.dispatch.dispatchedThrough],
        ["doc.dispatch.destination", view.dispatch.destination],
        ["doc.dispatch.termsOfDelivery", view.dispatch.termsOfDelivery],
      ] as const).filter(([, val]) => Boolean(val?.trim()))
    : [];
  const showConsignee = on.consignee && Boolean(view.consignee);
  const showMetaRow = Boolean(view.buyer || showConsignee || dispatchEntries.length || view.snapshot.fields?.length || (view.gst && view.placeOfSupply) || (on.cashier && view.snapshot.cashier));

  const total = (label: string, value: string, strong = false) => (
    <div
      className={`flex justify-between gap-4 px-2 py-0.5 ${
        strong ? `text-sm font-bold${classic ? " mt-1 border-t border-gray-800 pt-1.5" : ""}` : ""
      }`}
    >
      <span>{label}</span>
      <span className="font-mono tabular-nums">{value}</span>
    </div>
  );

  return (
    <div className="space-y-3 text-xs text-gray-900" data-testid={`invoice-template-${variant}`}>
      {on.copyLabel && !proforma ? <p className="text-right text-[10px] uppercase">{t("doc.original_copy")}</p> : null}
      <div
        className={`flex items-start justify-between gap-6 ${
          modern ? "rounded-xl bg-slate-900 px-6 py-5 text-white" : classic ? "border-b border-gray-300 pb-4" : box
        }`}
      >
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

      {showMetaRow ? (
        <div className="grid grid-cols-2 gap-3">
          <div className={`${box} space-y-2`}>
            {showConsignee && view.consignee ? (
              <div>
                <p className="text-[10px] font-bold uppercase text-gray-500">{t("doc.consignee")}</p>
                <p className="font-semibold">{view.consignee.name}</p>
                {view.consignee.phone ? <p>{view.consignee.phone}</p> : null}
                {view.consignee.address ? <p className="whitespace-pre-line">{view.consignee.address}</p> : null}
                {view.consignee.gstin ? <p>GSTIN {view.consignee.gstin}</p> : null}
                {view.consigneeState ? <p>{t("doc.state_name")}: {view.consigneeState}</p> : null}
              </div>
            ) : null}
            {view.buyer ? (
              <div className={showConsignee ? "border-t border-gray-200 pt-2" : ""}>
                <p className="text-[10px] font-bold uppercase text-gray-500">{t("print.buyer")}</p>
                <p className="font-semibold">{view.buyer.name}</p>
                {view.buyer.phone ? <p>{view.buyer.phone}</p> : null}
                {view.buyer.address ? <p className="whitespace-pre-line">{view.buyer.address}</p> : null}
                {view.buyer.gstin ? <p>GSTIN {view.buyer.gstin}</p> : null}
                {view.buyerState ? <p>{t("doc.state_name")}: {view.buyerState}</p> : null}
              </div>
            ) : null}
          </div>
          <div className={`${box} space-y-0.5`}>
            {view.gst && view.placeOfSupply ? <p>{t("doc.place_of_supply")}: {view.placeOfSupply}</p> : null}
            {dispatchEntries.map(([key, val]) => (
              <p key={key}><span className="text-gray-600">{t(key)}:</span> {val}</p>
            ))}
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
            {on.hsn ? <th className={head}>{t("print.hsn")}</th> : null}
            <th className={`${head} text-right`}>{t("common.qty")}</th>
            {showRateIncl ? <th className={`${head} text-right`}>{t("doc.rate_incl_tax")}</th> : null}
            <th className={`${head} text-right`}>{t("print.rate")}</th>
            {on.unit ? <th className={head}>{t("doc.per")}</th> : null}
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
                {on.lineNote && line.note ? (
                  <span className="block whitespace-pre-line text-[10px] italic text-gray-700">{line.note}</span>
                ) : null}
                {itemDetails(line, on, { skipHsn: on.hsn }).length ? (
                  <span className="block text-[10px] text-gray-600">{itemDetails(line, on, { skipHsn: on.hsn }).join(" · ")}</span>
                ) : null}
              </td>
              {on.hsn ? <td className={`${cell} font-mono`}>{line.hsn || "—"}</td> : null}
              <td className={`${cell} text-right`}>{qtyText(line, on)}</td>
              {showRateIncl ? <td className={`${cell} text-right font-mono`}>{formatPaise(line.rateInclPaise)}</td> : null}
              <td className={`${cell} text-right font-mono`}>{formatPaise(showRateIncl ? line.rateExclPaise : line.ratePaise)}</td>
              {on.unit ? <td className={cell}>{line.unit || "—"}</td> : null}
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
            <div className="flex items-baseline justify-between gap-2">
              <p><span className="font-semibold">{t("print.amount_in_words")}:</span> <em>{amountInWords(view.totalPaise)}</em></p>
              <span className="shrink-0 text-[10px] italic text-gray-600">E. &amp; O.E</span>
            </div>
          ) : null}
          {showTax && view.hsnTaxRows.length ? (
            <div className="space-y-1">
              <table className={`w-full border-collapse${classic ? " border border-gray-200" : ""}`} data-testid="hsn-tax-summary">
                <thead>
                  <tr>
                    <th className={`${summaryHead} text-left`}>{t("print.hsn")}</th>
                    <th className={`${summaryHead} text-right`}>{t("print.taxable_value")}</th>
                    {taxHeads.map((h) => (
                      <th key={h} className={`${summaryHead} text-right`}>{h}</th>
                    ))}
                    <th className={`${summaryHead} text-right`}>{t("doc.total_tax_amount")}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.hsnTaxRows.map((row) => (
                    <tr key={`${row.hsn}-${row.taxRateBp}`} className="font-mono">
                      <td className={summaryCell}>{row.hsn || "—"}</td>
                      <td className={`${summaryCell} text-right`}>{formatPaise(row.taxablePaise)}</td>
                      {taxOf(row).map((v, n) => (
                        <td key={n} className={`${summaryCell} text-right`}>
                          {formatPaise(v)}
                          <span className="block text-[9px] text-gray-500">{percent(row.taxRateBp / taxHeads.length)}</span>
                        </td>
                      ))}
                      <td className={`${summaryCell} text-right`}>{formatPaise(row.totalTaxPaise)}</td>
                    </tr>
                  ))}
                  <tr className="font-mono font-bold">
                    <td className={summaryCell}>{t("pos.total")}</td>
                    <td className={`${summaryCell} text-right`}>{formatPaise(view.taxablePaise)}</td>
                    {taxOf(view).map((v, n) => (
                      <td key={n} className={`${summaryCell} text-right`}>{formatPaise(v)}</td>
                    ))}
                    <td className={`${summaryCell} text-right`}>{formatPaise(view.totalTaxPaise)}</td>
                  </tr>
                </tbody>
              </table>
              {on.amountInWords && view.totalTaxPaise > 0 ? (
                <p><span className="font-semibold">{t("doc.tax_amount_in_words")}:</span> <em>{amountInWords(view.totalTaxPaise)}</em></p>
              ) : null}
            </div>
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

        <div
          className={
            modern
              ? "overflow-hidden rounded-xl border border-slate-200 py-2"
              : classic
                ? "py-1"
                : "border border-gray-800 py-1"
          }
        >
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

      <DeclarationBlock shop={shop} />
      <TermsBlock shop={shop} on={on} />
      {on.thankYou && !proforma ? <p className="text-center">{shop.profile?.receiptFooter || t("print.thank_you")}</p> : null}
      {on.signature || on.seal ? <SignBlock shop={shop} on={on} buyer={grid} /> : null}
      {shop.settings.jurisdiction.trim() ? (
        <p className="text-center text-[11px] font-semibold uppercase">{shop.settings.jurisdiction}</p>
      ) : null}
      {on.computerGenerated ? (
        <p className="text-center text-[10px] text-gray-600">{t("doc.computer_generated_note")}</p>
      ) : null}
    </div>
  );
}
