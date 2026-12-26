// SPDX-License-Identifier: Apache-2.0
/** Thermal receipt: "compact" (one line per item) or "detailed" (GST table, more room). */
import { amountInWords, formatPaise } from "@mytowncart-billing/core";
import type { BillDetail } from "@mytowncart-billing/storage";
import type { ReactNode } from "react";
import { t } from "../i18n";
import { formatDateTime } from "../lib/formatDate";
import { paymentModeLabel } from "../lib/labels";
import type { BillView } from "./billView";
import { invoiceTitle } from "./InvoiceTemplates";
import { itemDetails, percent, qtyText, rupees, ShopHeader, TermsBlock, UpiBlock, type Shop, type Toggles } from "./parts";

export function ReceiptDoc({ bill, view, shop, on, template }: { bill: BillDetail; view: BillView; shop: Shop; on: Toggles; template: string }) {
  const detailed = template === "detailed";
  const row = (label: ReactNode, value: string, strong = false) => (
    <div className={`flex justify-between gap-2 ${strong ? "text-sm font-bold" : ""}`}>
      <span>{label}</span>
      <span className="shrink-0">{value}</span>
    </div>
  );
  const rule = <hr className="my-1 border-dashed" />;

  return (
    <div className="font-mono text-xs leading-tight" data-testid={`receipt-template-${detailed ? "detailed" : "compact"}`}>
      <ShopHeader shop={shop} on={on} center />
      {rule}
      <p className="text-center font-bold uppercase">{invoiceTitle(view)}</p>
      {view.composition ? <p className="text-center">{t("doc.composition_declaration")}</p> : null}
      <p>{bill.number} · {formatDateTime(bill.createdAt)}{bill.status === "void" ? ` · ${t("print.void_copy")}` : ""}</p>
      {view.buyer ? <p>{t("bills.customer")}: {view.buyer.name}{view.buyer.phone ? ` (${view.buyer.phone})` : ""}</p> : null}
      {detailed && view.buyer?.address ? <p>{view.buyer.address}</p> : null}
      {view.buyer?.gstin ? <p>GSTIN {view.buyer.gstin}</p> : null}
      {view.interState ? <p>{t("doc.place_of_supply")}: {view.placeOfSupply}</p> : null}
      {view.snapshot.fields?.map((f) => <p key={f.label}>{f.label}: {f.value}</p>)}
      {on.cashier && view.snapshot.cashier ? <p>{t("doc.billed_by")}: {view.snapshot.cashier}</p> : null}
      {rule}
      {view.lines.map((line, i) => {
        const details = itemDetails(line, on);
        if (detailed && view.gst && line.taxRateBp > 0) details.push(`GST ${percent(line.taxRateBp)}`);
        return (
          <div key={i} className="mb-0.5">
            {detailed ? (
              <>
                <p className="font-bold">{line.name}</p>
                {row(`${qtyText(line, on)} × ${formatPaise(line.ratePaise)}`, formatPaise(line.totalPaise))}
              </>
            ) : (
              row(
                <>{line.name} <span className="whitespace-nowrap">{qtyText(line, on)}×{formatPaise(line.ratePaise)}</span></>,
                formatPaise(line.totalPaise),
              )
            )}
            {on.lineNote && line.note ? <p className="whitespace-pre-line text-[10px] italic text-gray-700">{line.note}</p> : null}
            {details.length ? <p className="text-[10px] text-gray-600">{details.join(" · ")}</p> : null}
          </div>
        );
      })}
      {rule}
      {view.gst && on.taxBreakdown ? (
        <>
          {row(t("print.taxable_value"), formatPaise(view.taxablePaise))}
          {view.taxRows.filter((r) => r.taxRateBp > 0).map((r) =>
            view.interState ? (
              <div key={r.taxRateBp}>{row(`IGST ${percent(r.taxRateBp)}`, formatPaise(r.igstPaise))}</div>
            ) : (
              <div key={r.taxRateBp}>
                {row(`${t("print.cgst")} ${percent(r.taxRateBp / 2)}`, formatPaise(r.cgstPaise))}
                {row(`${t("print.sgst")} ${percent(r.taxRateBp / 2)}`, formatPaise(r.sgstPaise))}
              </div>
            ),
          )}
        </>
      ) : null}
      {view.roundOffPaise !== 0 ? row(t("pos.round_off"), formatPaise(view.roundOffPaise)) : null}
      {row(t("pos.total"), rupees(view.totalPaise), true)}
      {on.discount && view.discountPaise > 0 ? row(t("doc.discount_included"), formatPaise(view.discountPaise)) : null}
      {on.mrp && view.savingsPaise > 0 ? row(t("doc.you_save"), formatPaise(view.savingsPaise)) : null}
      {bill.payments.map((p) => <div key={p.id}>{row(paymentModeLabel(p.mode), formatPaise(p.amountPaise))}</div>)}
      {on.changeBalance && view.changePaise > 0 ? (
        <>
          {row(t("doc.received"), formatPaise(view.tenderedPaise))}
          {row(t("pos.change_due"), formatPaise(view.changePaise))}
        </>
      ) : null}
      {on.changeBalance && view.creditPaise > 0 ? row(t("doc.total_balance"), rupees(view.previousBalancePaise + view.creditPaise), true) : null}
      {on.amountInWords ? <p className="italic">{amountInWords(view.totalPaise)}</p> : null}
      {detailed ? <p>{t("doc.item_count", { count: view.lines.length })}</p> : null}
      <TermsBlock shop={shop} on={on} />
      {bill.status !== "void" ? (
        <div className="mt-2 flex justify-center">
          {/* Only what is still unpaid: a paid bill must not invite a second payment. */}
          <UpiBlock shop={shop} on={on} amountPaise={view.creditPaise} note={bill.number} size={110} />
        </div>
      ) : null}
      {on.thankYou ? <p className="mt-2 text-center">{shop.profile?.receiptFooter || t("print.thank_you")}</p> : null}
    </div>
  );
}
