// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { formatPaise } from "@mytowncart-billing/core";
import type { BillSummary } from "@mytowncart-billing/storage";
import { t, type I18nKey } from "../i18n";
import { getRepository } from "../lib/repository";
import { formatDate } from "../lib/formatDate";
import { useIsPhone } from "../lib/phone";
import { useAppStore } from "../store/appStore";
import { EmptyState, PageHeader } from "../components/ui";

export function BillsScreen() {
  const navigate = useNavigate();
  const phone = useIsPhone();
  const dataVersion = useAppStore((s) => s.dataVersion);
  const [bills, setBills] = useState<BillSummary[]>([]);
  const [search, setSearch] = useState("");
  const [creditOnly, setCreditOnly] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const rows = await getRepository().listBills({ search: search || undefined });
      if (!cancelled) setBills(rows);
    })();
    return () => {
      cancelled = true;
    };
  }, [search, dataVersion]);

  const visibleBills = creditOnly
    ? bills.filter((b) => b.status === "active" && (b.creditPaise ?? 0) > 0)
    : bills;
  const creditBillCount = bills.filter((b) => b.status === "active" && (b.creditPaise ?? 0) > 0).length;

  return (
    <div>
      <PageHeader title={t("bills.title")} />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          className="w-full sm:w-72 rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder={t("bills.search_ph")}
          data-testid="bills-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5 text-xs font-semibold">
          <button
            type="button"
            data-testid="bills-filter-all"
            onClick={() => setCreditOnly(false)}
            className={`rounded-md px-3 py-1.5 transition-colors ${
              !creditOnly
                ? "bg-white text-blue-700 shadow-2xs ring-1 ring-gray-200"
                : "text-gray-600 hover:text-gray-900"
            }`}
          >
            {t("bills.filter.all")}
          </button>
          <button
            type="button"
            data-testid="bills-filter-credit"
            onClick={() => setCreditOnly(true)}
            className={`rounded-md px-3 py-1.5 transition-colors ${
              creditOnly
                ? "bg-white text-amber-700 shadow-2xs ring-1 ring-gray-200"
                : "text-gray-600 hover:text-gray-900"
            }`}
          >
            {t("bills.filter.credit")}
            {creditBillCount > 0 ? (
              <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-800">
                {creditBillCount}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      {visibleBills.length === 0 ? (
        <EmptyState
          title={t("bills.empty")}
          hint={t("bills.empty_hint")}
          action={
            <Link
              to="/"
              className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700"
            >
              {t("pos.title")}
            </Link>
          }
        />
      ) : phone ? (
        <div className="space-y-2.5">
          {visibleBills.map((b) => {
            const creditPaise = b.creditPaise ?? 0;
            const isPartial = b.status === "active" && creditPaise > 0 && creditPaise < b.totalPaise;
            const isFullCredit = b.status === "active" && creditPaise >= b.totalPaise && b.totalPaise > 0;
            return (
              <div
                key={b.id}
                onClick={() => navigate(`/bills/${b.id}`)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    navigate(`/bills/${b.id}`);
                  }
                }}
                tabIndex={0}
                role="link"
                className="cursor-pointer rounded-xl border border-gray-200 bg-white p-3.5 shadow-2xs transition-colors active:bg-gray-50"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-sm font-semibold text-gray-900">{b.number}</span>
                  <span className="shrink-0 font-mono text-base font-bold text-gray-900">
                    ₹{formatPaise(b.totalPaise)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-xs text-gray-600">
                  <span className="truncate font-medium text-gray-700">{b.customerName ?? "—"}</span>
                  <span className="shrink-0 whitespace-nowrap text-gray-500">{formatDate(b.createdAt)}</span>
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-gray-100 pt-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={
                        b.status === "void"
                          ? "rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700"
                          : "rounded bg-green-100 px-1.5 py-0.5 text-xs font-medium text-green-700"
                      }
                    >
                      {t(`bills.status.${b.status}` as I18nKey)}
                    </span>
                    {isPartial ? (
                      <span
                        data-testid={`bill-credit-badge-${b.number}`}
                        className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                      >
                        {t("bills.payment.partial")} · {t("bills.payment.credit_amount", { amount: formatPaise(creditPaise) })}
                      </span>
                    ) : isFullCredit ? (
                      <span
                        data-testid={`bill-credit-badge-${b.number}`}
                        className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                      >
                        {t("bills.payment.credit")}
                      </span>
                    ) : null}
                  </div>
                  <Link
                    to={`/bills/${b.id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="shrink-0 text-xs font-semibold text-blue-600 hover:text-blue-800"
                    data-testid={`bill-open-${b.number}`}
                  >
                    {t("bills.view")} →
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-left font-semibold text-gray-700">
                <th className="px-3 py-2.5">{t("bills.number")}</th>
                <th className="px-3 py-2.5">{t("bills.date")}</th>
                <th className="px-3 py-2.5">{t("bills.customer")}</th>
                <th className="px-3 py-2.5">{t("bills.status")}</th>
                <th className="px-3 py-2.5 text-right">{t("common.total")}</th>
                <th className="px-3 py-2.5">{t("common.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {visibleBills.map((b) => {
                const creditPaise = b.creditPaise ?? 0;
                const isPartial = b.status === "active" && creditPaise > 0 && creditPaise < b.totalPaise;
                const isFullCredit = b.status === "active" && creditPaise >= b.totalPaise && b.totalPaise > 0;
                return (
                <tr
                  key={b.id}
                  onClick={() => navigate(`/bills/${b.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      navigate(`/bills/${b.id}`);
                    }
                  }}
                  tabIndex={0}
                  role="link"
                  className="cursor-pointer border-b border-gray-100 last:border-0 hover:bg-gray-50 focus:bg-gray-50 focus:outline-none transition-colors"
                >
                  <td className="px-3 py-2.5 font-mono font-medium text-gray-900">{b.number}</td>
                  <td className="px-3 py-2.5 text-gray-700">{formatDate(b.createdAt)}</td>
                  <td className="px-3 py-2.5 text-gray-700">{b.customerName ?? "—"}</td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={
                          b.status === "void"
                            ? "rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700"
                            : "rounded bg-green-100 px-1.5 py-0.5 text-xs font-medium text-green-700"
                        }
                      >
                        {t(`bills.status.${b.status}` as I18nKey)}
                      </span>
                      {isPartial ? (
                        <span
                          data-testid={`bill-credit-badge-${b.number}`}
                          className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                        >
                          {t("bills.payment.partial")} · {t("bills.payment.credit_amount", { amount: formatPaise(creditPaise) })}
                        </span>
                      ) : isFullCredit ? (
                        <span
                          data-testid={`bill-credit-badge-${b.number}`}
                          className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800"
                        >
                          {t("bills.payment.credit")}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-gray-900">
                    ₹{formatPaise(b.totalPaise)}
                  </td>
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <Link
                      to={`/bills/${b.id}`}
                      className="text-sm font-medium text-blue-600 hover:text-blue-800 hover:underline"
                      data-testid={`bill-open-${b.number}`}
                    >
                      {t("bills.view")}
                    </Link>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
