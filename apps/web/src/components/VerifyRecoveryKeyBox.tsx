// SPDX-License-Identifier: Apache-2.0
import { useState, type FormEvent } from "react";
import { t } from "../i18n";

interface Props {
  verifiedAt: string | null;
  onVerify: (typedKey: string) => Promise<boolean>;
}

export function VerifyRecoveryKeyBox({ verifiedAt, onVerify }: Props) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"idle" | "ok" | "mismatch">("idle");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!typed.trim()) return;
    setBusy(true);
    setStatus("idle");
    try {
      const ok = await onVerify(typed);
      setStatus(ok ? "ok" : "mismatch");
      if (ok) {
        setTyped("");
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-2" data-testid="verify-key-box">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {verifiedAt ? (
          <span className="text-green-700" data-testid="verify-key-verified">
            {t("backup.key_verified_on", { when: new Date(verifiedAt).toLocaleDateString() })}
          </span>
        ) : (
          <span className="rounded bg-amber-50 px-2 py-0.5 text-amber-800 border border-amber-200" data-testid="verify-key-unverified">
            {t("backup.key_not_verified")}
          </span>
        )}
        <button
          type="button"
          className="text-blue-700 underline hover:text-blue-900 cursor-pointer"
          data-testid="verify-key-toggle"
          onClick={() => {
            setOpen((v) => !v);
            setStatus("idle");
            setTyped("");
          }}
        >
          {open ? t("common.cancel") : t("backup.key_verify_btn")}
        </button>
      </div>

      {status === "ok" ? (
        <p className="text-xs font-medium text-green-700" data-testid="verify-key-ok">
          {t("backup.key_verify_ok")}
        </p>
      ) : null}

      {open ? (
        <form onSubmit={(e) => void handleSubmit(e)} className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2">
          <label className="block text-xs font-medium text-gray-700">
            {t("backup.key_verify_prompt")}
            <input
              type="text"
              className="mt-1 w-full rounded border border-gray-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
              autoComplete="off"
              spellCheck={false}
              onPaste={(e) => e.preventDefault()}
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setStatus("idle");
              }}
              placeholder="XXXX XXXX XXXX XXXX …"
              data-testid="verify-key-input"
            />
          </label>
          {status === "mismatch" ? (
            <p className="text-xs font-medium text-red-600" data-testid="verify-key-mismatch">
              {t("backup.key_verify_mismatch")}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={busy || !typed.trim()}
            className="rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:bg-blue-300"
            data-testid="verify-key-submit"
          >
            {busy ? t("common.loading") : t("backup.key_verify_check")}
          </button>
        </form>
      ) : null}
    </div>
  );
}
