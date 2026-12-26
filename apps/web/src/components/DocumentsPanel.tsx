// SPDX-License-Identifier: Apache-2.0
/** Templates, switches and payment details for printed documents, with a live sample. */
import { useState } from "react";

import {
  APPLICABLE_TOGGLES,
  DOC_TEMPLATES,
  DOC_TYPES,
  DOCUMENT_SETTINGS_KEY,
  effectiveToggles,
  isValidUpiId,
  lockedToggles,
  presetSettings,
  PRESET_IDS,
  type DocType,
  type DocumentSettings,
  type PresetId,
} from "@mytowncart-billing/core";
import { t, type I18nKey } from "../i18n";
import { getRepository } from "../lib/repository";
import { useAppStore } from "../store/appStore";
import { DocumentPreview } from "./DocumentPreview";
import { TemplateSkeleton } from "./TemplateSkeleton";

const input = "mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900";
const label = "block text-xs font-medium text-gray-700";

export function DocumentsPanel() {
  const settings = useAppStore((s) => s.docSettings);
  const setSettings = useAppStore((s) => s.setDocSettings);
  const gstEnabled = useAppStore((s) => Boolean(s.profile?.gstEnabled));
  const [type, setType] = useState<DocType>("receipt");
  const gstInvoice = gstEnabled && settings.gstScheme === "regular";
  const on = effectiveToggles(settings, type, gstInvoice);
  const locked = lockedToggles(type, gstInvoice);

  const save = (next: DocumentSettings) => {
    setSettings(next);
    void getRepository().setAppSetting(DOCUMENT_SETTINGS_KEY, JSON.stringify(next));
  };
  const patch = (change: Partial<DocumentSettings>) => save({ ...settings, ...change });
  const patchDoc = (change: Partial<DocumentSettings["docs"][DocType]>) =>
    patch({ docs: { ...settings.docs, [type]: { ...settings.docs[type], ...change } } });

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-xs" data-testid="documents-panel">
      <h2 className="font-semibold text-gray-800">{t("doc.settings_title")}</h2>
      <p className="mb-4 text-xs text-gray-600">{t("doc.settings_hint")}</p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className={label}>
          {t("doc.preset")}
          <select
            className={input}
            data-testid="doc-preset"
            value={settings.preset}
            onChange={(e) => save(presetSettings(e.target.value as PresetId, settings))}
          >
            {PRESET_IDS.map((id) => <option key={id} value={id}>{t(`doc.preset.${id}` as I18nKey)}</option>)}
          </select>
        </label>
        <label className={label}>
          {t("doc.gst_scheme")}
          <select
            className={input}
            data-testid="doc-gst-scheme"
            value={settings.gstScheme}
            onChange={(e) => patch({ gstScheme: e.target.value as DocumentSettings["gstScheme"] })}
          >
            <option value="regular">{t("doc.scheme.regular")}</option>
            <option value="composition">{t("doc.scheme.composition")}</option>
          </select>
        </label>
        <label className={label}>
          {t("doc.paper_width")}
          <select
            className={input}
            data-testid="doc-paper-width"
            value={settings.paperWidth}
            onChange={(e) => patch({ paperWidth: e.target.value === "58" ? 58 : 80 })}
          >
            <option value={58}>58 mm</option>
            <option value={80}>80 mm</option>
          </select>
        </label>
        <label className={label}>
          {t("doc.upi_id")}
          <input className={input} data-testid="doc-upi" placeholder="name@bank" value={settings.upiId} onChange={(e) => patch({ upiId: e.target.value })} />
          {settings.upiId && !isValidUpiId(settings.upiId) ? <span className="text-red-600">{t("doc.upi_invalid")}</span> : null}
        </label>
        {(["accountName", "bankName", "accountNumber", "ifsc", "branch", "swift"] as const).map((key) => (
          <label key={key} className={label}>
            {t(`doc.bank.${key}` as I18nKey)}
            <input className={input} value={settings.bank[key]} onChange={(e) => patch({ bank: { ...settings.bank, [key]: e.target.value } })} />
          </label>
        ))}
        <label className={label}>
          {t("doc.jurisdiction")}
          <input
            className={input}
            data-testid="doc-jurisdiction"
            placeholder={t("doc.jurisdiction_ph")}
            value={settings.jurisdiction}
            onChange={(e) => patch({ jurisdiction: e.target.value })}
          />
        </label>
        <label className={label}>
          {t("doc.bill_fields")}
          <input
            className={input}
            data-testid="doc-bill-fields"
            value={settings.billFields.join(",")}
            onChange={(e) => patch({ billFields: e.target.value ? e.target.value.split(",") : [] })}
          />
        </label>
        <label className={`${label} sm:col-span-3`}>
          {t("doc.licence_text")}
          <textarea className={input} rows={2} value={settings.licenceText} onChange={(e) => patch({ licenceText: e.target.value })} />
        </label>
        <label className={`${label} sm:col-span-3`}>
          {t("doc.declaration")}
          <textarea
            className={input}
            rows={2}
            data-testid="doc-declaration"
            placeholder={t("doc.declaration_ph")}
            value={settings.declaration}
            onChange={(e) => patch({ declaration: e.target.value })}
          />
        </label>
        <label className={`${label} sm:col-span-3`}>
          {t("print.terms")}
          <textarea className={input} rows={2} data-testid="doc-terms" value={settings.terms} onChange={(e) => patch({ terms: e.target.value })} />
        </label>
        <label className="flex items-center gap-2 text-xs font-medium text-gray-700 sm:col-span-3">
          <input
            type="checkbox"
            data-testid="doc-invoice-fy-suffix"
            checked={settings.invoiceFySuffix}
            onChange={(e) => patch({ invoiceFySuffix: e.target.checked })}
          />
          {t("doc.invoice_fy_suffix")}
        </label>
      </div>

      <div className="mt-5 flex flex-wrap gap-1 border-b border-gray-200 pb-2">
        {DOC_TYPES.map((id) => (
          <button
            key={id}
            type="button"
            data-testid={`doc-tab-${id}`}
            aria-pressed={type === id}
            onClick={() => setType(id)}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold ${type === id ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-700"}`}
          >
            {t(`doc.type.${id}` as I18nKey)}
          </button>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-[240px_1fr]">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {DOC_TEMPLATES[type].map((id) => (
              <button
                key={id}
                type="button"
                data-testid={`doc-template-${id}`}
                aria-pressed={settings.docs[type].template === id}
                onClick={() => patchDoc({ template: id })}
                className={`flex flex-col gap-1.5 rounded-lg border-2 p-1.5 text-xs font-semibold ${
                  settings.docs[type].template === id ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-200 text-gray-700"
                }`}
              >
                <TemplateSkeleton type={type} template={id} />
                {t(`doc.template.${id}` as I18nKey)}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 lg:grid-cols-1">
            {APPLICABLE_TOGGLES[type].map((key) => (
              <label key={key} className="flex items-center gap-2 text-xs text-gray-700">
                <input
                  type="checkbox"
                  data-testid={`doc-toggle-${key}`}
                  checked={on[key]}
                  disabled={locked.includes(key)}
                  onChange={(e) => patchDoc({ toggles: { ...settings.docs[type].toggles, [key]: e.target.checked } })}
                />
                {t(`doc.toggle.${key}` as I18nKey)}
                {locked.includes(key) ? <span className="text-gray-500">({t("doc.required")})</span> : null}
              </label>
            ))}
          </div>
        </div>
        <DocumentPreview type={type} settings={settings} />
      </div>
    </section>
  );
}
