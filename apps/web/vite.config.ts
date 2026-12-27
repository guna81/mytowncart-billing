// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin, type ResolvedConfig } from "vite";

function collectPrecacheUrls(outDir: string): string[] {
  const urls = new Set<string>([
    "./",
    "manifest.webmanifest",
    "brand/logo-mark.svg",
    "pwa/icon-192.png",
  ]);
  const assetsDir = join(outDir, "assets");
  try {
    for (const entry of readdirSync(assetsDir)) {
      // Precache JS and CSS bundles so offline boot works immediately; keep
      // large optional .wasm files on-demand (preloaded on phones by main.tsx).
      if (entry.endsWith(".js") || entry.endsWith(".css")) {
        urls.add(`assets/${entry}`);
      }
    }
  } catch {
    /* assets directory absent */
  }
  return Array.from(urls).sort();
}

function hostedPwaSwPlugin(hosted: boolean): Plugin {
  let resolved: ResolvedConfig | null = null;
  return {
    name: "mtc-pwa-sw",
    apply: "build",
    configResolved(config) {
      resolved = config;
    },
    closeBundle() {
      if (!hosted || !resolved) return;
      const outDir = resolve(resolved.root, resolved.build.outDir);
      const swPath = join(outDir, "sw.js");
      let swSource: string;
      try {
        swSource = readFileSync(swPath, "utf8");
      } catch {
        return;
      }
      const precacheUrls = collectPrecacheUrls(outDir);
      const hash = createHash("sha256");
      for (const rel of precacheUrls) {
        const filePath = join(outDir, rel === "./" ? "index.html" : rel);
        try {
          const st = statSync(filePath);
          hash.update(`${rel}:${st.size}:${Math.trunc(st.mtimeMs)}\n`);
        } catch {
          hash.update(`${rel}\n`);
        }
      }
      const version = hash.digest("hex").slice(0, 12);
      const stamped = swSource
        .replace("__MTC_CACHE_VERSION__", version)
        .replace(
          /\/\* __MTC_PRECACHE_URLS__ \*\/ \[[^\]]*\]/,
          JSON.stringify(precacheUrls),
        );
      writeFileSync(swPath, stamped, "utf8");
    },
  };
}

export default defineConfig(({ command, mode }) => {
  // `--mode hosted` (build:hosted) is a production build of the hosted web app.
  // `--mode android` (build:android) is a production build bundled inside the
  // Capacitor Android APK: it enables hosted-mode IndexedDB + cloud backup
  // (VITE_HOSTED=1) plus Android native bridges (VITE_ANDROID_APP=1), without
  // the web PWA manifest / service worker.
  const androidApp = mode === "android";
  if (mode === "hosted" || androidApp) process.env.VITE_HOSTED = "1";
  if (androidApp) process.env.VITE_ANDROID_APP = "1";
  const env = loadEnv(mode === "hosted" || androidApp ? "production" : mode, process.cwd(), "VITE_MTC_");
  if (command === "build") {
    const allowed: Record<string, string> = {
      VITE_MTC_API_URL: "https://api.mytowncart.com/api/v1/integrations",
      VITE_MTC_WEB_URL: "https://api.mytowncart.com",
    };
    for (const [key, value] of Object.entries(allowed)) {
      if (env[key] && env[key].replace(/\/+$/, "") !== value) {
        throw new Error(`${key} must target production in a release build`);
      }
    }
  }
  // Hosted web app (D2/D13): relative asset paths so it can live under any
  // path (it is served at the root of billing.mytowncart.com), plus the PWA manifest.
  // Old links to the landing page's sections (e.g. /#download, opened by
  // released desktop builds) now land on the app, so send those to /download/.
  // App routes use "#/…", so these plain anchors never clash with them.
  const hosted = process.env.VITE_HOSTED === "1";
  const hostedWeb = hosted && !androidApp;
  const hostedHtml = {
    name: "mtc-hosted-html",
    transformIndexHtml(html: string) {
      if (!hosted) return html;
      const withRelativeIcon = html.replace(
        'href="/brand/logo-mark.svg"',
        'href="./brand/logo-mark.svg"',
      );
      if (androidApp) {
        return withRelativeIcon.replace(
          "</head>",
          '    <meta name="theme-color" content="#1d4ed8" />\n  </head>',
        );
      }
      return withRelativeIcon
        .replace(
          "<title>",
          "<script>if (/^#(download|features|improvements|start|privacy|faq)$/.test(location.hash)) " +
            'location.replace("download/" + location.hash);</script>\n    ' +
            '<link rel="canonical" href="https://billing.mytowncart.com/" />\n    ' +
            '<meta name="description" content="Free GST billing and POS for local shops, in your browser. ' +
            'Sign in with your MyTownCart seller account; bills are backed up, encrypted, automatically." />\n    ' +
            '<meta property="og:site_name" content="MyTownCart Billing" />\n    ' +
            '<meta property="og:type" content="website" />\n    ' +
            '<meta property="og:title" content="MyTownCart Billing — Free GST billing &amp; POS in your browser" />\n    ' +
            '<meta property="og:description" content="Free GST billing and POS for local shops, in your browser. ' +
            'Sign in with your MyTownCart seller account; bills are backed up, encrypted, automatically." />\n    ' +
            '<meta property="og:url" content="https://billing.mytowncart.com/" />\n    ' +
            '<meta property="og:locale" content="en_IN" />\n    ' +
            '<meta property="og:image" content="https://billing.mytowncart.com/screenshots/og.png" />\n    ' +
            '<meta property="og:image:width" content="1200" />\n    ' +
            '<meta property="og:image:height" content="630" />\n    ' +
            '<meta name="twitter:card" content="summary_large_image" />\n    ' +
            '<meta name="twitter:title" content="MyTownCart Billing — Free GST billing &amp; POS in your browser" />\n    ' +
            '<meta name="twitter:description" content="Free GST billing and POS for local shops, in your browser." />\n    ' +
            '<meta name="twitter:image" content="https://billing.mytowncart.com/screenshots/og.png" />\n    <title>',
        )
        .replace(
          "</head>",
          '    <link rel="manifest" href="./manifest.webmanifest" />\n' +
            '    <meta name="theme-color" content="#1d4ed8" />\n' +
            '    <meta name="mobile-web-app-capable" content="yes" />\n' +
            '    <meta name="apple-mobile-web-app-capable" content="yes" />\n' +
            '    <meta name="apple-mobile-web-app-status-bar-style" content="default" />\n' +
            '    <meta name="apple-mobile-web-app-title" content="MTC Billing" />\n' +
            '    <link rel="apple-touch-icon" sizes="180x180" href="./pwa/apple-touch-icon-180.png" />\n  </head>',
        );
    },
  };
  return {
  base: hosted ? "./" : "/",
  plugins: [react(), tailwindcss(), hostedHtml, hostedPwaSwPlugin(hostedWeb)],
  // Tauri expects a fixed dev port.
  server: { port: 5173 },
  clearScreen: false,
  };
});
