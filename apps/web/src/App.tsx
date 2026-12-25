// SPDX-License-Identifier: Apache-2.0
import { OwnerOnly } from "./components/OwnerOnly";
import { useEffect, useState } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";

import { Layout } from "./components/Layout";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PrintView } from "./print/PrintView";
import { t } from "./i18n";
import { startDesktopAutoBackupScheduler } from "./lib/autoBackup";
import { restoreCatalogConnection } from "./lib/connection";
import { useAutoSync } from "./lib/autoSync";
import { DIAGNOSTICS_KEY, setDiagnosticsEnabled } from "./lib/diagnostics";
import { DOCUMENT_SETTINGS_KEY, parseDocumentSettings } from "@mytowncart-billing/core";
import { SHOP_LOGO_KEY, SHOP_SEAL_KEY, SHOP_SIGNATURE_KEY } from "./lib/shopLogo";
import { getRepository, isLanServer } from "./lib/repository";
import { refreshLoginState } from "./lib/roles";
import { PinLockModal } from "./components/PinLockModal";
import { BillDetailScreen } from "./screens/BillDetailScreen";
import { BillsScreen } from "./screens/BillsScreen";
import { CustomersScreen } from "./screens/CustomersScreen";
import { DashboardScreen } from "./screens/DashboardScreen";
import { ItemFormScreen } from "./screens/ItemFormScreen";
import { ItemsScreen } from "./screens/ItemsScreen";
import { CategoriesScreen } from "./screens/CategoriesScreen";
import { BarcodeLabelsScreen } from "./screens/BarcodeLabelsScreen";
import { MyTownCartScreen } from "./screens/MyTownCartScreen";
import { PosScreen } from "./screens/PosScreen";
import { ReportsScreen } from "./screens/ReportsScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SetupWizard } from "./screens/SetupWizard";
import { RestoreBackupScreen } from "./screens/RestoreBackupScreen";
import { StockScreen } from "./screens/StockScreen";
import { StockAuditScreen } from "./screens/StockAuditScreen";
import { SuppliersScreen } from "./screens/SuppliersScreen";
import { PurchasesScreen } from "./screens/PurchasesScreen";
import { PurchaseFormScreen } from "./screens/PurchaseFormScreen";
import { DayEndScreen } from "./screens/DayEndScreen";
import { UsersScreen } from "./screens/UsersScreen";
import { useAppStore } from "./store/appStore";

export function App() {
  const booted = useAppStore((s) => s.booted);
  const profile = useAppStore((s) => s.profile);
  const locale = useAppStore((s) => s.locale);
  const setProfile = useAppStore((s) => s.setProfile);
  const setShopLogo = useAppStore((s) => s.setShopLogo);
  const setSignImages = useAppStore((s) => s.setSignImages);
  const setDocSettings = useAppStore((s) => s.setDocSettings);
  const setBooted = useAppStore((s) => s.setBooted);
  const runUpdateCheck = useAppStore((s) => s.runUpdateCheck);

  useAutoSync();

  // LAN browsers have no session yet, and the host rejects every command but
  // the PIN ones until they sign in, so boot must wait for the PIN screen.
  const [needsLogin, setNeedsLogin] = useState(false);
  const [loginChecked, setLoginChecked] = useState(!isLanServer());
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootAttempt, setBootAttempt] = useState(0);
  const setCurrentUser = useAppStore((s) => s.setCurrentUser);

  useEffect(() => {
    if (loginChecked) return;
    let cancelled = false;
    void (async () => {
      try {
        await refreshLoginState();
        if (cancelled) return;
        setNeedsLogin(useAppStore.getState().loginRequired && !useAppStore.getState().currentUser);
        setLoginChecked(true);
      } catch (err) {
        if (cancelled) return;
        setBootError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { cancelled = true; };
  }, [loginChecked, bootAttempt]);

  useEffect(() => {
    if (!loginChecked || needsLogin) return;
    let cancelled = false;
    let stopAutoBackup: (() => void) | null = null;
    setBootError(null);
    void (async () => {
      try {
        const repo = getRepository();
        const [p, diag, logo, savedDocs, signature, seal] = await Promise.all([
          repo.getShopProfile(),
          repo.getAppSetting(DIAGNOSTICS_KEY),
          repo.getAppSetting(SHOP_LOGO_KEY),
          repo.getAppSetting(DOCUMENT_SETTINGS_KEY),
          repo.getAppSetting(SHOP_SIGNATURE_KEY),
          repo.getAppSetting(SHOP_SEAL_KEY),
        ]);
        if (cancelled) return;
        await restoreCatalogConnection().catch((err) => console.warn("Could not load MyTownCart connection", err));
        if (cancelled) return;
        setProfile(p);
        setShopLogo(logo);
        setSignImages(signature, seal);
        setDocSettings(parseDocumentSettings(savedDocs));
        // Pilot diagnostics stay off unless the seller opted in (B4).
        setDiagnosticsEnabled(diag === "1");
        setBooted(true);
        // No shop profile = first run or just reset: an empty backup would only
        // bury the owner's real backups under a newer, empty file.
        if (p) stopAutoBackup = startDesktopAutoBackupScheduler();
        void runUpdateCheck();
      } catch (err) {
        if (cancelled) return;
        setBootError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      stopAutoBackup?.();
    };
  }, [loginChecked, needsLogin, bootAttempt, setProfile, setShopLogo, setSignImages, setDocSettings, setBooted, runUpdateCheck]);

  if (needsLogin) {
    return (
      <PinLockModal
        isOpen
        isQuickLock={true}
        onClose={() => {}}
        onSuccess={(user) => {
          setCurrentUser(user);
          useAppStore.getState().setIsLocked(false);
          setNeedsLogin(false);
        }}
      />
    );
  }

  if (bootError) {
    return (
      <main className="p-8 max-w-md mx-auto space-y-4 text-gray-800" data-testid="app-boot-error">
        <p className="text-sm text-red-700">{bootError}</p>
        <button
          type="button"
          className="rounded bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          onClick={() => setBootAttempt((n) => n + 1)}
          data-testid="app-boot-retry"
        >
          {t("hosted.retry")}
        </button>
      </main>
    );
  }

  if (!booted) {
    return <main className="p-8 text-gray-600">{t("common.loading")}</main>;
  }

  // First run: no shop profile yet → setup wizard only.
  if (!profile) {
    return (
      <HashRouter>
        <Routes>
          <Route path="/setup" element={<SetupWizard />} />
          <Route path="/restore" element={<RestoreBackupScreen />} />
          <Route path="*" element={<Navigate to="/setup" replace />} />
        </Routes>
      </HashRouter>
    );
  }

  return (
    <HashRouter key={locale}>
      <Layout>
        <ErrorBoundary>
          <Routes>
            <Route path="/" element={<PosScreen />} />
            <Route path="/dashboard" element={<OwnerOnly><DashboardScreen /></OwnerOnly>} />
            <Route path="/items" element={<ItemsScreen />} />
            <Route path="/items/labels" element={<BarcodeLabelsScreen />} />
            <Route path="/categories" element={<OwnerOnly><CategoriesScreen /></OwnerOnly>} />
            <Route path="/items/new" element={<OwnerOnly><ItemFormScreen /></OwnerOnly>} />
            <Route path="/items/:id/edit" element={<OwnerOnly><ItemFormScreen /></OwnerOnly>} />
            <Route path="/bills" element={<BillsScreen />} />
            <Route path="/bills/:id" element={<BillDetailScreen />} />
            <Route path="/customers" element={<CustomersScreen />} />
            <Route path="/suppliers" element={<OwnerOnly><SuppliersScreen /></OwnerOnly>} />
            <Route path="/purchases" element={<OwnerOnly><PurchasesScreen /></OwnerOnly>} />
            <Route path="/purchases/new" element={<OwnerOnly><PurchaseFormScreen /></OwnerOnly>} />
            <Route path="/stock" element={<StockScreen />} />
            <Route path="/stock-audit" element={<OwnerOnly><StockAuditScreen /></OwnerOnly>} />
            <Route path="/day-end" element={<DayEndScreen />} />
            <Route path="/users" element={<OwnerOnly><UsersScreen /></OwnerOnly>} />
            <Route path="/reports" element={<OwnerOnly><ReportsScreen /></OwnerOnly>} />
            <Route path="/mytowncart" element={<OwnerOnly><MyTownCartScreen /></OwnerOnly>} />
            <Route path="/settings" element={<OwnerOnly><SettingsScreen /></OwnerOnly>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ErrorBoundary>
      </Layout>
      <PrintView />
    </HashRouter>
  );
}
