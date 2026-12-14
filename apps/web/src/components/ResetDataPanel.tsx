// SPDX-License-Identifier: Apache-2.0
/**
 * Factory reset (desktop only). A danger-zone card opens a dialog that:
 *  1. warns exactly what is deleted and what is not,
 *  2. offers a full encrypted backup first (creating the recovery key if
 *     needed) — the reset stays blocked until a backup is made or the owner
 *     explicitly ticks "no backup",
 *  3. requires typing RESET, then wipes everything and restarts the app.
 */
import { useEffect, useState } from "react";
import { openFolder } from "@mytowncart-billing/backup";
import { getSessionToken } from "@mytowncart-billing/storage";

import { t } from "../i18n";
import { createRecoveryKey, hasRecoveryKey, revealRecoveryKey } from "../lib/cryptoStore";
import { createFullBackup, resolveBackupFolder, type FullBackupResult } from "../lib/fullBackup";
import { invoke } from "../lib/shell";
import { isInTauri } from "../lib/tauri";
import { Modal } from "./ui";

const CONFIRM_WORD = "RESET";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function ResetDataPanel() {
  const [open, setOpen] = useState(false);
  if (!isInTauri()) return null;

  return (
    <section
      className="rounded-xl border border-red-200 bg-white p-5 shadow-xs text-sm text-gray-700"
      data-testid="reset-data-panel"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="font-semibold text-red-700 text-base mb-1">{t("reset.title")}</h2>
          <p className="text-gray-600 text-xs sm:text-sm max-w-xl">{t("reset.desc")}</p>
        </div>
        <button
          type="button"
          data-testid="reset-data-open"
          onClick={() => setOpen(true)}
          className="shrink-0 self-start sm:self-center rounded-lg border border-red-300 bg-white px-4 py-2 text-xs sm:text-sm font-semibold text-red-700 hover:bg-red-50 cursor-pointer transition-colors"
        >
          {t("reset.open_btn")}
        </button>
      </div>
      {open ? <ResetDialog onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

type Phase = "idle" | "backing_up" | "resetting" | "restarting" | "reopen";

function ResetDialog({ onClose }: { onClose(): void }) {
  const [folder, setFolder] = useState<string | null | undefined>(undefined);
  const [keyState, setKeyState] = useState<"loading" | "none" | "ready">("loading");
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [backup, setBackup] = useState<FullBackupResult | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [skipBackup, setSkipBackup] = useState(false);
  const [removeKey, setRemoveKey] = useState(false);
  const [typed, setTyped] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void resolveBackupFolder().then(setFolder, () => setFolder(null));
    void hasRecoveryKey(invoke).then(
      (has) => setKeyState(has ? "ready" : "none"),
      () => setKeyState("none"),
    );
  }, []);

  const busy = phase !== "idle";
  const finished = phase === "restarting" || phase === "reopen";
  const keyAcknowledged = keyState === "ready" && freshKey === null;
  const backupSatisfied = backup !== null || skipBackup;
  const canReset = backupSatisfied && typed.trim().toUpperCase() === CONFIRM_WORD && !busy;

  const createKey = async () => {
    setBackupError(null);
    try {
      setFreshKey(await createRecoveryKey(invoke));
      setKeyState("ready");
    } catch (err) {
      setBackupError(t("reset.backup_failed", { message: errorText(err) }));
    }
  };

  const runBackup = async () => {
    if (!folder) return;
    setBackupError(null);
    setPhase("backing_up");
    try {
      const result = await createFullBackup(folder);
      setBackup(result);
      setSkipBackup(false);
    } catch (err) {
      const message = errorText(err);
      setBackupError(
        message === "no_recovery_key"
          ? t("backup.key_required")
          : message.startsWith("backup_unverified")
            ? t("backup.verify_failed")
            : t("reset.backup_failed", { message }),
      );
    } finally {
      setPhase("idle");
    }
  };

  const runReset = async () => {
    if (!canReset) return;
    setError(null);
    setPhase("resetting");
    try {
      await invoke("reset_all_data", {
        removeRecoveryKey: removeKey,
        session: getSessionToken(),
      });
    } catch (err) {
      const msg = errorText(err);
      if (msg.startsWith("restart_required:")) {
        try {
          window.localStorage.clear();
          window.sessionStorage.clear();
        } catch {
          // storage can be unavailable; the database is already gone
        }
        setError(t("reset.failed", { message: msg.slice("restart_required:".length) }));
        setPhase("reopen");
        return;
      }
      setError(t("reset.failed", { message: msg }));
      setPhase("idle");
      return;
    }
    // Language, sidebar and other per-device preferences go too.
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // storage can be unavailable; the database is what matters
    }
    setPhase("restarting");
    try {
      await invoke("restart_app");
      // The restart is only requested; if the app is still here after a few
      // seconds, ask the owner to reopen it by hand.
      window.setTimeout(() => setPhase("reopen"), 8000);
    } catch {
      setPhase("reopen");
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      closable={!busy && !finished}
      title={<span className="text-red-700">{t("reset.modal_title")}</span>}
      maxWidth="max-w-xl"
      testId="reset-data-modal"
    >
      {finished ? (
        <div className="space-y-3">
          {error ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900" data-testid="reset-error">
              {error}
            </p>
          ) : null}
          <p
            className="rounded-lg bg-green-50 border border-green-200 p-3 text-green-800"
            data-testid="reset-data-done"
          >
            {phase === "restarting" ? t("reset.restarting") : t("reset.done_reopen")}
          </p>
        </div>
      ) : (
        <div className="space-y-4 text-sm text-gray-700">
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-900" data-testid="reset-data-warning">
            <p className="font-semibold">⚠ {t("reset.warning_title")}</p>
            <ul className="mt-2 list-disc pl-5 space-y-0.5">
              <li>{t("reset.lose_catalog")}</li>
              <li>{t("reset.lose_sales")}</li>
              <li>{t("reset.lose_people")}</li>
              <li>{t("reset.lose_settings")}</li>
              <li>{t("reset.lose_photos")}</li>
              <li>{t("reset.lose_account")}</li>
            </ul>
            <p className="mt-2 font-semibold">{t("reset.cannot_undo")}</p>
          </div>
          <p className="text-gray-600">{t("reset.not_affected")}</p>

          <div className="border-t border-gray-100 pt-3" data-testid="reset-data-backup">
            <h3 className="font-semibold text-gray-900">{t("reset.step_backup")}</h3>

            {folder === undefined || keyState === "loading" ? (
              <p className="mt-1 text-gray-500">{t("common.loading")}</p>
            ) : folder === null ? (
              <p className="mt-1 text-amber-800">{t("reset.backup_no_folder")}</p>
            ) : (
              <>
                <p className="mt-1 break-all text-gray-600">{t("reset.backup_desc", { folder })}</p>

                {keyState === "none" ? (
                  <div className="mt-2">
                    <p className="text-amber-800">{t("reset.backup_need_key")}</p>
                    <button
                      type="button"
                      className="mt-2 rounded bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 cursor-pointer"
                      data-testid="reset-create-key"
                      onClick={() => void createKey()}
                    >
                      {t("backup.key_create")}
                    </button>
                  </div>
                ) : null}

                {freshKey ? (
                  <div className="mt-2 rounded bg-amber-50 p-3" data-testid="reset-key-panel">
                    <p className="text-amber-900">{t("backup.key_show_once")}</p>
                    <p className="my-2 break-all font-mono text-lg font-bold tracking-wider">{freshKey}</p>
                    <button
                      type="button"
                      className="rounded border border-amber-300 bg-white px-3 py-1.5 text-sm cursor-pointer"
                      data-testid="reset-key-ack"
                      onClick={() => setFreshKey(null)}
                    >
                      {t("backup.key_saved")}
                    </button>
                  </div>
                ) : null}

                {keyAcknowledged ? (
                  <div className="mt-2 space-y-2">
                    <p className="text-gray-600">{t("reset.backup_key_hint")}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="rounded bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:bg-blue-300 cursor-pointer disabled:cursor-not-allowed"
                        data-testid="reset-backup-now"
                        disabled={busy}
                        onClick={() => void runBackup()}
                      >
                        {phase === "backing_up" ? t("reset.backup_saving") : t("reset.backup_btn")}
                      </button>
                      <button
                        type="button"
                        className="rounded border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50 cursor-pointer"
                        data-testid="reset-key-reveal"
                        onClick={() =>
                          void revealRecoveryKey(invoke).then(setRevealedKey, (err) =>
                            setBackupError(t("reset.backup_failed", { message: errorText(err) })),
                          )
                        }
                      >
                        {t("backup.key_reveal")}
                      </button>
                      {revealedKey ? (
                        <code className="break-all rounded bg-gray-100 px-2 py-1">{revealedKey}</code>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </>
            )}

            {backup ? (
              <div className="mt-2 rounded-lg border border-green-200 bg-green-50 p-3 text-green-800" data-testid="reset-backup-done">
                <p>
                  ✓{" "}
                  {t("reset.backup_done", {
                    file: backup.file,
                    items: backup.itemCount ?? 0,
                    photos: backup.photoCount ?? 0,
                  })}
                </p>
                <button
                  type="button"
                  className="mt-1 text-sm text-green-900 underline cursor-pointer"
                  onClick={() => void openFolder(invoke, backup.folder).catch(() => {})}
                >
                  {t("backup.open_folder")}
                </button>
              </div>
            ) : null}
            {backupError ? (
              <p className="mt-2 text-red-600" data-testid="reset-backup-error">{backupError}</p>
            ) : null}

            {backup === null ? (
              <label className="mt-3 flex items-start gap-2 text-gray-800">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  data-testid="reset-skip-backup"
                  checked={skipBackup}
                  disabled={busy}
                  onChange={(e) => setSkipBackup(e.target.checked)}
                />
                <span>{t("reset.skip_backup")}</span>
              </label>
            ) : null}
          </div>

          <div className="border-t border-gray-100 pt-3" data-testid="reset-data-confirm">
            <h3 className="font-semibold text-gray-900">{t("reset.step_confirm")}</h3>
            {keyState === "ready" ? (
              <label className="mt-2 flex items-start gap-2 text-gray-700">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  data-testid="reset-remove-key"
                  checked={removeKey}
                  disabled={busy}
                  onChange={(e) => setRemoveKey(e.target.checked)}
                />
                <span>{t("reset.remove_key")}</span>
              </label>
            ) : null}
            <label className="mt-3 block text-sm font-medium text-gray-700">
              {t("reset.type_prompt", { word: CONFIRM_WORD })}
              <input
                className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-mono text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500 disabled:bg-gray-100"
                data-testid="reset-confirm-input"
                value={typed}
                autoComplete="off"
                spellCheck={false}
                disabled={!backupSatisfied || busy}
                placeholder={CONFIRM_WORD}
                onChange={(e) => setTyped(e.target.value)}
              />
            </label>
            {error ? (
              <p className="mt-2 text-red-600" data-testid="reset-error">{error}</p>
            ) : null}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="rounded border border-gray-300 bg-white px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-50 cursor-pointer"
                disabled={busy}
                onClick={onClose}
              >
                {t("reset.cancel")}
              </button>
              <button
                type="button"
                className="rounded bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:bg-red-300 disabled:cursor-not-allowed cursor-pointer"
                data-testid="reset-data-confirm-btn"
                disabled={!canReset}
                onClick={() => void runReset()}
              >
                {phase === "resetting" ? t("reset.working") : t("reset.confirm_btn")}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
