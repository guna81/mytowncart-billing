// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";

import { APP_NAME } from "@mytowncart-billing/core";
import { t, type I18nKey } from "../i18n";
import { useIsPhone } from "../lib/phone";
import { useAppStore } from "../store/appStore";

export interface MobileNavItem {
  to: string;
  key: I18nKey;
  icon: (active: boolean) => ReactNode;
}

const TABS = ["/", "/bills", "/items", "/customers"];

const tabCls = (active: boolean) =>
  `flex h-14 flex-1 min-w-0 flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
    active ? "text-blue-700" : "text-gray-600"
  }`;

/** Bottom tab bar for phones. `footer` holds what the sidebar keeps at its foot. */
export function MobileNav({ items, footer }: { items: MobileNavItem[]; footer: ReactNode }) {
  const { pathname } = useLocation();
  const phone = useIsPhone();
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [pathname]);

  const tabs = TABS.flatMap((to) => items.filter((item) => item.to === to));
  const rest = items.filter((item) => !TABS.includes(item.to));
  const moreActive = more || rest.some((item) => pathname.startsWith(item.to));

  // Not merely hidden: a second copy of every menu link would sit in the desktop page.
  if (!phone) return null;

  return (
    <div className="shrink-0">
      {more ? (
        <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/40" onClick={() => setMore(false)}>
          <div
            className="max-h-[80dvh] overflow-y-auto rounded-t-2xl bg-white p-3 pb-[calc(4rem+env(safe-area-inset-bottom))]"
            data-testid="mobile-more"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="grid grid-cols-3 gap-2">
              {rest.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) =>
                    `flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border p-2 text-center text-xs font-medium ${
                      isActive ? "border-blue-200 bg-blue-50 text-blue-700" : "border-gray-200 text-gray-700"
                    }`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {item.icon(isActive)}
                      <span>{t(item.key)}</span>
                    </>
                  )}
                </NavLink>
              ))}
            </div>
            {footer}
          </div>
        </div>
      ) : null}
      <nav className="relative z-40 flex border-t border-gray-200 bg-white pb-[env(safe-area-inset-bottom)]" data-testid="mobile-tabs">
        {tabs.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.to === "/"} className={({ isActive }) => tabCls(isActive && !more)} onClick={() => setMore(false)}>
            {({ isActive }) => (
              <>
                {item.icon(isActive && !more)}
                <span className="max-w-full truncate px-1">{t(item.key)}</span>
              </>
            )}
          </NavLink>
        ))}
        <button type="button" className={tabCls(moreActive)} aria-expanded={more} data-testid="mobile-more-btn" onClick={() => setMore((v) => !v)}>
          <span className="text-lg leading-5" aria-hidden="true">•••</span>
          <span>{t("nav.more")}</span>
        </button>
      </nav>
    </div>
  );
}

/** Top bar for phones: branded app header on main tabs, back + title on secondary screens. */
export function MobileBack() {
  const phone = useIsPhone();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const profile = useAppStore((s) => s.profile);
  const subscriptionActive = useAppStore((s) => s.subscriptionActive);
  if (!phone) return null;

  if (TABS.includes(pathname)) {
    const shopName = profile?.name?.trim();
    return (
      <header
        className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-gray-200 bg-white px-3.5"
        data-testid="mobile-header"
      >
        <NavLink
          to="/"
          aria-label={`${APP_NAME} home`}
          className="flex min-w-0 items-center gap-2 focus:outline-none"
        >
          <img
            src={`${import.meta.env.BASE_URL}brand/logo-mark.svg`}
            alt={APP_NAME}
            className="h-7 w-7 shrink-0"
            data-testid="mobile-app-logo"
          />
          <div className="min-w-0 leading-tight">
            <p className="truncate text-sm font-bold tracking-tight text-gray-900">
              {shopName || "MyTownCart"}
            </p>
            <p className="truncate text-[10px] font-semibold uppercase tracking-wider text-blue-600">
              {shopName ? "MyTownCart Billing" : "Billing POS"}
            </p>
          </div>
        </NavLink>
        {subscriptionActive !== null ? (
          <Link
            to="/mytowncart"
            data-testid="mobile-plan-badge"
            className={
              subscriptionActive
                ? "shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white"
                : "shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gray-700"
            }
          >
            {subscriptionActive ? "Plus" : "Free"}
          </Link>
        ) : null}
      </header>
    );
  }

  return (
    <div className="flex h-14 shrink-0 items-center gap-1 border-b border-gray-200 bg-white px-1">
      <button
        type="button"
        data-testid="mobile-back"
        aria-label={t("common.back")}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-700 active:bg-gray-100"
        // Opened directly (a link or reload), there is nothing to go back to.
        onClick={() => ((window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate("/"))}
      >
        <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 12H5m0 0l7 7m-7-7l7-7" />
        </svg>
      </button>
      {/* PageHeader renders the screen's title here. */}
      <div id="mobile-title" className="min-w-0 flex-1" />
    </div>
  );
}
