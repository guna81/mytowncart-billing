// SPDX-License-Identifier: Apache-2.0
/** Blocks shared by the document templates. */
import { formatPaise, gstStateLabel, isValidUpiId, type DocToggle, type DocumentSettings } from "@mytowncart-billing/core";
import type { ShopProfile } from "@mytowncart-billing/storage";
import { UpiQrCode } from "../components/UpiQrCode";
import { t } from "../i18n";
import { SignatureImages } from "./SignatureImages";
import type { ViewLine } from "./billView";

export type Toggles = Record<DocToggle, boolean>;

export interface Shop {
  profile: ShopProfile | null;
  settings: DocumentSettings;
  logo?: string | null;
  signature?: string | null;
  seal?: string | null;
}

export const rupees = (paise: number) => `₹${formatPaise(paise)}`;
export const percent = (bp: number) => `${bp / 100}%`;

export function ShopHeader({ shop, on, center }: { shop: Shop; on: Toggles; center?: boolean }) {
  const { profile, settings, logo } = shop;
  const stateLabel = on.gstin && profile?.gstin ? gstStateLabel(profile.gstin) : "";
  return (
    <div className={center ? "text-center" : "flex items-start gap-3"}>
      {on.logo && logo ? (
        <img src={logo} alt="" className={center ? "mx-auto mb-1 h-10 max-w-[120px] object-contain grayscale" : "h-14 w-14 object-contain"} />
      ) : null}
      <div>
        <p className={center ? "text-sm font-bold" : "text-xl font-bold"}>{profile?.name ?? ""}</p>
        {on.address && profile?.address ? <p className="whitespace-pre-line">{profile.address}</p> : null}
        {on.phone && profile?.phone ? <p>{profile.phone}</p> : null}
        {on.gstin && profile?.gstin ? <p>GSTIN {profile.gstin}</p> : null}
        {stateLabel ? <p>{t("doc.state_name")}: {stateLabel}</p> : null}
        {settings.licenceText ? <p className="whitespace-pre-line">{settings.licenceText}</p> : null}
      </div>
    </div>
  );
}

/** Lines printed under an item name. */
export function itemDetails(line: ViewLine, on: Toggles, opts?: { skipHsn?: boolean }): string[] {
  return [
    !opts?.skipHsn && on.hsn && line.hsn ? `HSN ${line.hsn}` : "",
    on.mrp && line.mrpPaise > 0 ? `MRP ${formatPaise(line.mrpPaise)}` : "",
    on.discount && line.discountPaise > 0 ? `${t("doc.discount")} ${formatPaise(line.discountPaise)}` : "",
    on.batch && line.batch ? `${t("doc.batch")} ${line.batch}` : "",
    on.serial && line.serial ? `${t("doc.serial")} ${line.serial}` : "",
    ...(on.customColumns ? line.attributes : []),
  ].filter(Boolean);
}

export const qtyText = (line: ViewLine, on: Toggles) => (on.unit && line.unit ? `${line.qty} ${line.unit}` : line.qty);

export function UpiBlock({ shop, on, amountPaise, note, size = 100 }: { shop: Shop; on: Toggles; amountPaise: number; note: string; size?: number }) {
  if (!on.upiQr || amountPaise <= 0 || !isValidUpiId(shop.settings.upiId)) return null;
  return (
    <UpiQrCode
      vpa={shop.settings.upiId.trim()}
      payeeName={shop.profile?.name || "Store"}
      amountPaise={amountPaise}
      transactionNote={note}
      size={size}
    />
  );
}

export function BankBlock({ shop, on }: { shop: Shop; on: Toggles }) {
  const bank = shop.settings.bank;
  if (!on.bankDetails || !bank.accountNumber) return null;
  const branchIfsc = [bank.branch, bank.ifsc ? `IFSC ${bank.ifsc}` : ""].filter(Boolean).join(" · ");
  return (
    <div className="text-xs">
      <p className="font-semibold">{t("doc.bank_details")}</p>
      <p>{[bank.accountName, bank.bankName].filter(Boolean).join(" · ")}</p>
      <p>A/C {bank.accountNumber}{branchIfsc ? ` · ${branchIfsc}` : ""}</p>
      {bank.swift ? <p>{t("doc.bank.swift")}: {bank.swift}</p> : null}
    </div>
  );
}

export function DeclarationBlock({ shop }: { shop: Shop }) {
  if (!shop.settings.declaration.trim()) return null;
  return (
    <div className="text-xs">
      <p className="font-semibold">{t("doc.declaration")}</p>
      <p className="whitespace-pre-line">{shop.settings.declaration}</p>
    </div>
  );
}

export function TermsBlock({ shop, on }: { shop: Shop; on: Toggles }) {
  if (!on.terms || !shop.settings.terms.trim()) return null;
  return (
    <div className="text-xs">
      <p className="font-semibold">{t("print.terms")}</p>
      <p className="whitespace-pre-line">{shop.settings.terms}</p>
    </div>
  );
}

export function SignBlock({ shop, on, buyer }: { shop: Shop; on: Toggles; buyer?: boolean }) {
  const signature = on.signature ? shop.signature : null;
  const seal = on.seal ? shop.seal : null;
  return (
    <div className="mt-8 flex items-end justify-between gap-6 text-xs">
      <div className="text-center">
        {buyer ? (
          <>
            <div className="mb-1 w-40 border-b border-gray-400" />
            <p>{t("doc.receiver_signature")}</p>
          </>
        ) : null}
      </div>
      <div className="min-w-[200px] text-center">
        {shop.profile?.name ? <p className="font-semibold">For {shop.profile.name}</p> : null}
        <SignatureImages signature={signature} seal={seal} />
        {!signature && !seal ? <div className="h-10" /> : null}
        <div className="border-t border-gray-400 pt-1">{t("print.authorised_signatory")}</div>
      </div>
    </div>
  );
}
