// SPDX-License-Identifier: Apache-2.0
/** Privacy policy, terms and grievance officer links for the hosted web app. */
import { t } from "../../i18n";
import { LEGAL_LINKS } from "../../lib/hosted/mode";

const linkCls = "font-medium text-slate-600 hover:text-[#1D4ED8] underline underline-offset-2 decoration-slate-300 hover:decoration-[#1D4ED8] transition-colors";

export function LegalLinks(props: { note?: boolean; centered?: boolean }) {
  return (
    <div
      className={`text-xs text-slate-500 space-y-1.5 ${props.centered ? "text-center" : ""}`}
      data-testid="hosted-legal"
    >
      {props.note ? <p className="leading-relaxed">{t("hosted.legal_note")}</p> : null}
      <p className={`flex flex-wrap gap-x-3 gap-y-1 ${props.centered ? "justify-center" : ""}`}>
        <a href={LEGAL_LINKS.privacy} target="_blank" rel="noopener noreferrer" className={linkCls}>
          {t("hosted.legal_privacy")}
        </a>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <a href={LEGAL_LINKS.terms} target="_blank" rel="noopener noreferrer" className={linkCls}>
          {t("hosted.legal_terms")}
        </a>
        <span aria-hidden="true" className="text-slate-300">·</span>
        <a href={LEGAL_LINKS.grievance} target="_blank" rel="noopener noreferrer" className={linkCls}>
          {t("hosted.legal_grievance")}
        </a>
      </p>
    </div>
  );
}
