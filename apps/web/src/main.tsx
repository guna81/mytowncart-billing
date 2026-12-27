// SPDX-License-Identifier: Apache-2.0
import { isPhone } from "./lib/phone";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { LanGate } from "./components/LanGate";
import { isLanServer } from "./lib/repository";
import { HostedGate } from "./components/hosted/HostedGate";
import { isHosted } from "./lib/hosted/mode";
import { initPwa } from "./lib/hosted/pwa";
import "./styles.css";

// Hosted web app: capture beforeinstallprompt early and register public/sw.js.
// Desktop and dev never register it.
if (isHosted()) {
  initPwa();
  if ("serviceWorker" in navigator && window.isSecureContext && isPhone()) {
    window.addEventListener("load", () => {
      // Cache the barcode decoder on phones, so the first scan works offline too.
      void navigator.serviceWorker.ready
        .then(async () => (await import("./lib/scanner")).preloadDecoder())
        .catch(() => {});
    });
  }
}

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    {isHosted() ? (
      <HostedGate>
        <App />
      </HostedGate>
    ) : isLanServer() ? (
      <LanGate>
        <App />
      </LanGate>
    ) : (
      <App />
    )}
  </StrictMode>,
);
