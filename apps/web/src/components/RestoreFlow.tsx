// SPDX-License-Identifier: Apache-2.0
/**
 * Restore from a master backup: pick the file, type its recovery key, review
 * what is inside, then confirm. Used in Settings and on a brand-new install
 * (before the shop is even set up), which is the dead-PC recovery case.
 */
import { useEffect, useState } from "react";

import {
  BACKUP_SETTINGS_KEY,
  defaultBackupDir,
  parseBackupSettings,
  restoreBackup,
} from "@mytowncart-billing/backup";
import type { CloudBackup } from "@mytowncart-billing/connector-mytowncart";

import { t } from "../i18n";
import { loadConnection } from "../lib/connection";
import {
  hasRecoveryKey,
  openBackupBytes,
  openBackupFile,
  saveRecoveryKey,
  type BackupOpenResult,
} from "../lib/cryptoStore";
import {
  downloadDesktopCloudBackup,
  fetchManagedDesktopKey,
  hasBackupWriteScope,
  listDesktopCloudBackups,
} from "../lib/desktopCloudBackup";
import { confirmAction, invoke, invokeRaw, pickPath } from "../lib/shell";
import { getRepository } from "../lib/repository";
import { isInTauri } from "../lib/tauri";

/** Newest database schema this app can open. */
export const SUPPORTED_BACKUP_SCHEMA = 5;

const inputCls = "mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 shadow-2xs font-mono";
const labelCls = "block text-sm font-medium text-gray-700";

type Opened = Extract<BackupOpenResult, { ok: true }>;

function megabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function RestoreFlow() {
  const [source, setSource] = useState<"file" | "cloud">("file");
  const [cloudAvailable, setCloudAvailable] = useState(false);
  const [cloudList, setCloudList] = useState<CloudBackup[] | null>(null);
  const [cloudId, setCloudId] = useState("");
  const [managedKey, setManagedKey] = useState<Uint8Array | null>(null);
  const [path, setPath] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [result, setResult] = useState<{ kept: string; keySaved: boolean } | null>(null);

  useEffect(() => {
    if (!isInTauri()) return;
    void loadConnection()
      .then((c) => setCloudAvailable(hasBackupWriteScope(c?.scopes)))
      .catch(() => setCloudAvailable(false));
  }, []);

  useEffect(() => {
    if (source !== "cloud" || !cloudAvailable || cloudList !== null) return;
    void listDesktopCloudBackups()
      .then((list) => {
        setCloudList(list);
        if (list[0] && !cloudId) setCloudId(list[0].id);
      })
      .catch((err) => {
        setCloudList([]);
        setError(t("backup.restore_failed", { message: errorText(err) }));
      });
    void fetchManagedDesktopKey()
      .then(setManagedKey)
      .catch(() => setManagedKey(null));
  }, [source, cloudAvailable, cloudList, cloudId]);

  if (!isInTauri()) return <p className="text-gray-500">{t("backup.unsupported")}</p>;

  const reset = () => {
    setOpened(null);
    setError(null);
  };

  const browse = async () => {
    let defPath: string | undefined;
    try {
      const repo = getRepository();
      const raw = await repo.getAppSetting(BACKUP_SETTINGS_KEY);
      const s = parseBackupSettings(raw);
      if (s?.folder) {
        defPath = s.folder;
      } else {
        defPath = await defaultBackupDir(invoke);
      }
    } catch {
      // non-fatal if path resolution fails
    }
    const chosen = await pickPath({
      directory: false,
      title: t("backup.restore_path"),
      defaultPath: defPath,
    });
    if (chosen) {
      setPath(chosen);
      reset();
    }
  };

  const check = async () => {
    reset();
    setBusy(true);
    try {
      const effectiveKey: string | Uint8Array =
        source === "cloud" && key.trim() === "" && managedKey !== null ? managedKey : key;
      const out =
        source === "cloud"
          ? await openBackupBytes(await downloadDesktopCloudBackup(cloudId), effectiveKey)
          : await openBackupFile(invokeRaw, path.trim(), key);
      if (!out.ok) {
        setError(
          out.error === "wrong_key" || out.error === "bad_key"
            ? t("backup.restore_wrong_key")
            : out.error === "not_backup"
              ? t("backup.restore_not_backup")
              : t("backup.restore_corrupt"),
        );
        return;
      }
      if (out.schemaVersion > SUPPORTED_BACKUP_SCHEMA) {
        setError(t("backup.restore_newer"));
        return;
      }
      setOpened(out);
    } catch (err) {
      setError(t("backup.restore_failed", { message: errorText(err) }));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (opened === null) return;
    if (!await confirmAction(t("backup.restore_confirm"))) return;
    setError(null);
    setBusy(true);
    try {
      const kept = await restoreBackup(invokeRaw, opened.plain);
      // A new PC has no key in its keychain yet; keep the one just proven good
      // so the next automatic backup works without extra steps.
      let keySaved = false;
      if (!(await hasRecoveryKey(invoke))) {
        await saveRecoveryKey(invoke, opened.key);
        keySaved = true;
      }
      setResult({ kept, keySaved });
      setOpened(null);
    } catch (err) {
      setError(t("backup.restore_failed", { message: errorText(err) }));
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <div className="rounded bg-green-50 p-3 text-green-800" data-testid="backup-restore-done">
        <p>{t("backup.restore_done", { path: result.kept })}</p>
        {result.keySaved ? <p className="mt-1">{t("backup.restore_key_saved")}</p> : null}
      </div>
    );
  }

  const summary = opened?.summary;
  return (
    <div data-testid="backup-restore">
      <p className="text-gray-500">{t("backup.restore_intro")}</p>
      {cloudAvailable ? (
        <div className="mt-2 flex gap-2" data-testid="backup-restore-source">
          <button
            type="button"
            className={`rounded border px-3 py-1 text-xs font-medium ${source === "file" ? "border-blue-600 bg-blue-50 text-blue-700" : "border-gray-300 bg-white text-gray-700"}`}
            onClick={() => { setSource("file"); reset(); }}
          >
            {t("backup.restore_source_file")}
          </button>
          <button
            type="button"
            className={`rounded border px-3 py-1 text-xs font-medium ${source === "cloud" ? "border-blue-600 bg-blue-50 text-blue-700" : "border-gray-300 bg-white text-gray-700"}`}
            onClick={() => { setSource("cloud"); reset(); }}
          >
            {t("backup.restore_source_cloud")}
          </button>
        </div>
      ) : null}
      {source === "cloud" ? (
        <label className={`${labelCls} mt-2`}>
          {t("backup.restore_cloud_pick")}
          <select
            className={inputCls}
            data-testid="backup-restore-cloud-select"
            value={cloudId}
            disabled={cloudList === null || cloudList.length === 0}
            onChange={(e) => { setCloudId(e.target.value); reset(); }}
          >
            {cloudList === null ? (
              <option value="">{t("backup.checking")}</option>
            ) : cloudList.length === 0 ? (
              <option value="">{t("backup.cloud_none")}</option>
            ) : (
              cloudList.map((b) => (
                <option key={b.id} value={b.id}>
                  {new Date(b.createdAt).toLocaleString()} ({megabytes(b.sizeBytes)} MB)
                </option>
              ))
            )}
          </select>
        </label>
      ) : (
        <label className={`${labelCls} mt-2`}>
          {t("backup.restore_path")}
          <div className="flex gap-2">
            <input
              className={inputCls}
              data-testid="backup-restore-path"
              value={path}
              onChange={(e) => {
                setPath(e.target.value);
                reset();
              }}
            />
            <button
              type="button"
              className="mt-1 shrink-0 rounded border border-gray-300 bg-white px-3 py-2 text-sm"
              data-testid="backup-restore-browse"
              onClick={() => void browse()}
            >
              {t("backup.browse")}
            </button>
          </div>
        </label>
      )}
      {source === "cloud" && managedKey !== null ? (
        <p
          className="mt-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-800"
          data-testid="backup-restore-managed-key"
        >
          {t("backup.restore_managed_key_hint")}
        </p>
      ) : null}
      <label className={`${labelCls} mt-2`}>
        {t("backup.restore_key")}
        <input
          className={inputCls}
          data-testid="backup-restore-key"
          placeholder={source === "cloud" && managedKey !== null ? t("backup.restore_key_optional_ph") : undefined}
          value={key}
          onChange={(e) => {
            setKey(e.target.value);
            reset();
          }}
        />
      </label>

      {error ? (
        <p className="mt-2 text-red-600" data-testid="backup-restore-error">
          {error}
        </p>
      ) : null}

      {opened && summary ? (
        <div className="mt-3 rounded border border-blue-200 bg-blue-50 p-3" data-testid="backup-restore-review">
          <p className="font-medium text-blue-900">{t("backup.review_title")}</p>
          <ul className="mt-1 list-disc pl-5 text-blue-900">
            <li>{t("backup.review_date", { when: new Date(opened.createdAt).toLocaleString() })}</li>
            {summary.itemCount !== null ? (
              <li>{t("backup.review_items", { count: summary.itemCount })}</li>
            ) : null}
            {summary.photoCount !== null && summary.photoBytes !== null ? (
              <li>
                {t("backup.review_photos", {
                  count: summary.photoCount,
                  mb: megabytes(summary.photoBytes),
                })}
              </li>
            ) : (
              <li className="text-amber-800">{t("backup.review_no_photos")}</li>
            )}
          </ul>
        </div>
      ) : null}

      <div className="mt-3 flex gap-2">
        <button
          type="button"
          className="rounded border border-gray-300 bg-white px-3 py-1.5 text-sm"
          data-testid="backup-restore-check"
          disabled={
            busy ||
            (source === "cloud"
              ? cloudId === "" || (key.trim() === "" && managedKey === null)
              : path.trim() === "" || key.trim() === "")
          }
          onClick={() => void check()}
        >
          {busy && !opened ? t("backup.checking") : t("backup.check")}
        </button>
        <button
          type="button"
          className="rounded border border-red-300 bg-white px-3 py-1.5 text-sm text-red-700 disabled:opacity-40"
          data-testid="backup-restore-start"
          disabled={busy || opened === null}
          onClick={() => void restore()}
        >
          {t("backup.restore_start")}
        </button>
      </div>
    </div>
  );
}
