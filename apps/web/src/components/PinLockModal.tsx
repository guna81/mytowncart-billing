// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type FormEvent } from "react";
import { DEMO_CASHIER_PIN, DEMO_OWNER_PIN, type User, type UserRole } from "@mytowncart-billing/storage";
import { Button, Modal } from "./ui";
import { t } from "../i18n";
import { loadConnection } from "../lib/connection";
import { startDesktopOAuthSignIn } from "../lib/desktopOAuth";
import { isAndroidApp, isHosted } from "../lib/hosted/mode";
import { startAndroidOAuthSignIn, startHostedOAuthSignIn } from "../lib/hosted/oauth";
import { getHostedRepository, isDemo } from "../lib/hosted/session";
import { getRepository, isInTauri, isLanServer } from "../lib/repository";
import { refreshLoginState } from "../lib/roles";
import { useAppStore } from "../store/appStore";

interface Props {
  isOpen: boolean;
  onClose?: () => void;
  onSuccess: (user: User) => void;
  requiredRole?: UserRole;
  title?: string;
  prompt?: string;
  isQuickLock?: boolean;
}

export function PinLockModal({
  isOpen,
  onClose,
  onSuccess,
  requiredRole,
  title,
  prompt,
  isQuickLock = false,
}: Props) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [hasUsers, setHasUsers] = useState<boolean | null>(null);
  const [showForgot, setShowForgot] = useState(false);
  const [canOAuthReset, setCanOAuthReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getRepository()
      .listUsers()
      .then((users) => {
        if (cancelled) return;
        const valid = users.filter((u) => u.isActive && u.hasPin);
        setHasUsers(valid.length > 0);
      })
      .catch(() => {
        if (!cancelled) setHasUsers(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!showForgot) return;
    let cancelled = false;
    if (isLanServer() || isDemo()) {
      setCanOAuthReset(false);
      return;
    }
    if (isHosted()) {
      setCanOAuthReset(true);
      return;
    }
    if (isInTauri()) {
      void Promise.all([
        loadConnection().catch(() => null),
        getRepository().getAppSetting("catalog.seller").catch(() => null),
      ]).then(([conn, seller]) => {
        if (!cancelled) setCanOAuthReset(Boolean(conn || seller));
      });
    } else {
      setCanOAuthReset(false);
    }
    return () => {
      cancelled = true;
    };
  }, [showForgot]);

  const handleOAuthPinReset = async () => {
    setResetting(true);
    setResetError(null);
    try {
      if (isHosted()) {
        if (isAndroidApp()) {
          const res = await startAndroidOAuthSignIn(getHostedRepository(), { purpose: "pin_reset" });
          if (!res.ok) {
            setResetError(
              res.otherShop
                ? t("users.forgot_other_shop")
                : res.message || t("users.forgot_reset_failed"),
            );
            return;
          }
          await refreshLoginState();
          useAppStore.getState().setCurrentUser(null);
          useAppStore.getState().setIsLocked(false);
          setShowForgot(false);
          onClose?.();
          return;
        }
        await startHostedOAuthSignIn({ purpose: "pin_reset" });
        return;
      }

      if (isInTauri()) {
        await startDesktopOAuthSignIn();
        await getRepository().resetAllPins();
        await refreshLoginState();
        useAppStore.getState().setCurrentUser(null);
        useAppStore.getState().setIsLocked(false);
        setShowForgot(false);
        onClose?.();
      }
    } catch (err) {
      setResetError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetting(false);
    }
  };

  const handleSubmit = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!pin.trim()) return;

    try {
      setVerifying(true);
      setError(null);
      const user = await getRepository().verifyPin(pin.trim(), requiredRole);
      if (!user) {
        setError(t("users.invalid_pin"));
        setPin("");
        return;
      }
      setPin("");
      onSuccess(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPin("");
    } finally {
      setVerifying(false);
    }
  };

  const handleDigit = (d: string) => {
    if (pin.length < 6) {
      const next = pin + d;
      setPin(next);
      if (next.length === 4) {
        // Auto-check on 4 digits
        setTimeout(() => {
          void (async () => {
            try {
              const u = await getRepository().verifyPin(next, requiredRole);
              if (u) {
                setPin("");
                onSuccess(u);
              }
            } catch {
              // Ignore background verify
            }
          })();
        }, 100);
      }
    }
  };

  // If locked but no users exist in the system, allow closing/dismissing
  const canDismiss = !isQuickLock || hasUsers === false;
  const handleDismiss = () => {
    if (onClose) {
      try {
        onClose();
      } catch (err) {
        console.error("onClose failed:", err);
      }
    }
    if (isQuickLock) {
      useAppStore.getState().setIsLocked(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleDismiss}
      closable={canDismiss}
      hideCloseButton={!canDismiss}
      title={title ?? (isQuickLock ? t("users.locked") : t("users.supervisor_title"))}
      maxWidth="max-w-xs"
      dataTestId="pin-lock-modal"
    >
      {hasUsers === false ? (
        <div className="space-y-4 py-2 text-center">
          <p className="text-xs text-amber-700 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
            {t("users.lock_no_users_msg")}
          </p>
          <div className="pt-2 flex justify-center">
            <Button variant="primary" type="button" onClick={handleDismiss}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : showForgot ? (
        <div className="space-y-3 text-xs text-gray-700" data-testid="pin-forgot-panel">
          <p className="rounded-lg border border-gray-200 bg-gray-50 p-2.5">
            {t("users.forgot_cashier_hint")}
          </p>
          {isLanServer() ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-900">
              {t("users.forgot_lan_hint")}
            </p>
          ) : (
            <>
              {canOAuthReset ? (
                <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50/70 p-3">
                  <p className="text-blue-950">{t("users.forgot_oauth_intro")}</p>
                  <Button
                    variant="primary"
                    type="button"
                    className="w-full"
                    data-testid="pin-forgot-oauth"
                    disabled={resetting}
                    onClick={() => void handleOAuthPinReset()}
                  >
                    {resetting ? t("users.forgot_resetting") : t("users.forgot_oauth_btn")}
                  </Button>
                </div>
              ) : null}
              {isInTauri() ? (
                <div className="space-y-1.5 rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-gray-600">
                  <p className="font-semibold text-gray-800">{t("users.forgot_desktop_title")}</p>
                  <p>{t("users.forgot_desktop_steps")}</p>
                  <code className="block rounded bg-gray-900 px-2 py-1.5 font-mono text-[11px] text-gray-100 break-all">
                    sqlite3 mytowncart-billing.db &quot;DELETE FROM user_pins;&quot;
                  </code>
                </div>
              ) : null}
            </>
          )}
          {resetError ? (
            <p className="rounded bg-red-50 p-2 text-xs font-medium text-red-600" data-testid="pin-forgot-error">
              {resetError}
            </p>
          ) : null}
          <div className="pt-1 flex justify-start">
            <Button
              variant="secondary"
              type="button"
              data-testid="pin-forgot-back"
              disabled={resetting}
              onClick={() => {
                setShowForgot(false);
                setResetError(null);
              }}
            >
              {t("users.forgot_back")}
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <p className="text-center text-xs text-gray-500">
            {prompt ?? (isQuickLock ? "Enter PIN to unlock terminal" : t("users.supervisor_prompt"))}
          </p>

          {isDemo() ? (
            <p
              className="text-center text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5"
              data-testid="pin-demo-hint"
            >
              {requiredRole === "owner"
                ? t("users.demo_pin_owner_hint", { ownerPin: DEMO_OWNER_PIN })
                : t("users.demo_pins_hint", {
                    ownerPin: DEMO_OWNER_PIN,
                    cashierPin: DEMO_CASHIER_PIN,
                  })}
            </p>
          ) : null}

          <div className="flex justify-center">
            <input
              type="password"
              autoFocus
              maxLength={6}
              data-testid="pin-input"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              className="w-40 text-center tracking-[0.5em] text-2xl font-mono font-bold rounded-lg border-2 border-gray-300 py-2 focus:border-blue-500 focus:outline-none"
              placeholder="••••"
            />
          </div>

          {/* Numeric PIN Keypad */}
          <div className="grid grid-cols-3 gap-2 px-4">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
              <button
                key={n}
                type="button"
                className="h-11 rounded-lg border border-gray-200 bg-gray-50 text-base font-semibold text-gray-800 hover:bg-gray-100 active:bg-gray-200"
                onClick={() => handleDigit(String(n))}
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              className="h-11 rounded-lg border border-gray-200 bg-gray-50 text-xs font-medium text-gray-500 hover:bg-gray-100"
              onClick={() => setPin("")}
            >
              Clear
            </button>
            <button
              type="button"
              className="h-11 rounded-lg border border-gray-200 bg-gray-50 text-base font-semibold text-gray-800 hover:bg-gray-100 active:bg-gray-200"
              onClick={() => handleDigit("0")}
            >
              0
            </button>
            <button
              type="button"
              className="h-11 rounded-lg border border-gray-200 bg-gray-50 text-xs font-medium text-gray-500 hover:bg-gray-100"
              onClick={() => setPin((p) => p.slice(0, -1))}
            >
              ⌫
            </button>
          </div>

          {error ? (
            <p className="text-center text-xs font-medium text-red-600 bg-red-50 p-1.5 rounded">
              {error}
            </p>
          ) : null}

          <div className="flex justify-between items-center pt-2">
            {!isQuickLock && onClose ? (
              <Button variant="secondary" type="button" onClick={onClose}>
                {t("common.cancel")}
              </Button>
            ) : <div />}
            <Button
              variant="primary"
              type="submit"
              data-testid="pin-submit"
              disabled={verifying || pin.length < 4}
            >
              {verifying ? t("common.saving") : t("users.unlock")}
            </Button>
          </div>

          {!isDemo() ? (
            <div className="pt-1 text-center">
              <button
                type="button"
                className="text-xs font-medium text-blue-700 hover:text-blue-900 underline underline-offset-2 cursor-pointer"
                data-testid="pin-forgot-link"
                onClick={() => {
                  setResetError(null);
                  setShowForgot(true);
                }}
              >
                {t("users.forgot_link")}
              </button>
            </div>
          ) : null}
        </form>
      )}
    </Modal>
  );
}
