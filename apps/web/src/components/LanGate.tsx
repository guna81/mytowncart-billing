// SPDX-License-Identifier: Apache-2.0
// A LAN browser must hold the shop's password (or this start's key) before the
// app loads, because every data request needs it.
import { useEffect, useState, type ReactNode } from "react";

import { APP_NAME } from "@mytowncart-billing/core";
import { rememberAccessKey, resolveAccessKey } from "@mytowncart-billing/storage";
import { t, type I18nKey } from "../i18n";

export function LanGate({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<I18nKey | null>(null);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const check = async (key: string, typed: boolean) => {
    setChecking(true);
    try {
      const { status } = await fetch("/api/auth", { headers: { "X-MTC-Key": key }, cache: "no-store" });
      if (status === 204) {
        if (typed) rememberAccessKey(key);
        setOpen(true);
      } else {
        setError(status === 429 ? "lan.gate_locked" : typed ? "lan.gate_wrong" : null);
      }
    } catch {
      setError("lan.gate_offline");
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void check(resolveAccessKey(), false);
  }, []);

  if (open) return <>{children}</>;

  return (
    <main className="flex min-h-dvh items-center justify-center bg-gray-50 px-4 py-8 text-gray-800">
      <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
              />
            </svg>
          </div>
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-600">{APP_NAME}</p>
        </div>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void check(password, true);
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor="lan-gate-password" className="block text-base font-semibold text-gray-900">
              {t("lan.gate_title")}
            </label>
            <div className="relative">
              <input
                id="lan-gate-password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                autoCapitalize="off"
                autoFocus
                placeholder="••••••••"
                className="w-full rounded-xl border border-gray-300 bg-white py-3 pl-3.5 pr-11 text-gray-900 shadow-2xs transition-colors focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
              />
              <button
                type="button"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-1 flex w-10 items-center justify-center rounded-lg text-gray-500 hover:text-gray-700"
              >
                {showPassword ? (
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                  </svg>
                ) : (
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          {error ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {t(error)}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={checking || password === ""}
            className="h-12 w-full rounded-xl bg-blue-600 font-semibold text-white shadow-xs transition-colors hover:bg-blue-700 active:bg-blue-800 disabled:opacity-50"
          >
            {t("lan.gate_open")}
          </button>
        </form>
      </div>
    </main>
  );
}
