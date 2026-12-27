// SPDX-License-Identifier: Apache-2.0
import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.mytowncart.billing",
  appName: "MyTownCart Billing",
  webDir: "../web/dist-android",
  server: {
    // Matches backend CORS_ALLOWED_ORIGIN_REGEXES (`^https?://localhost(:[0-9]+)?$`).
    androidScheme: "https",
    hostname: "localhost",
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
